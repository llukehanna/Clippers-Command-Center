// scripts/game-night.ts
// Game-night live runner, launched hourly by .github/workflows/game-night.yml.
//
// 0. Runs form a chain (scripts/lib/runner-chain.ts): GitHub runs only ~2–3
//    of the 15 hourly launches a day, so every run ends by dispatching its
//    successor (workflow_dispatch, which GitHub doesn't drop) — after the
//    game, or near its time limit while idle — and some run is always
//    waiting. The hourly cron only restarts a broken chain.
// 1. Looks for a Clippers game that isn't final and tips within the next
//    LEAD_MINUTES (or tipped in the last 4 hours), asking ESPN first so idle
//    checks never wake the database. None → re-checks hourly until near the
//    time limit, then hands off. A run that wouldn't have a whole game's time
//    left at tip hands off 40 min before tip instead of mid-game.
//    Pregame insights are written at start (not for preseason games, nor after
//    tip) and again at tip − 75 min.
//    The lead is long because GitHub drops scheduled runs at busy times —
//    whole evenings of the hourly cron have gone missing — so any launch that
//    does fire in the hours before tip catches the game and sleeps until then.
// 2. Sleeps until ~10 minutes before tip, then polls with the adaptive cadence
//    in scripts/lib/live-cadence.ts (2–30 s by game phase) via
//    scripts/lib/live-poller.ts, writing live_state on every change.
// 3. When the scoreboard says Final, finalizes the game (box scores, stints,
//    advanced stats; from ESPN's summary or, last, the final live doc,
//    provisionally, while the NBA refuses its box score — the nightly league
//    sync swaps in the NBA's), ingests the play-by-play, writes postgame
//    insights for the game and refreshes pregame insights for the next one
//    (scripts/lib/insights/engine/hooks.ts), asks the workflow to start the post-game pipeline
//    (league sync, stats, insights — postgame=true in $GITHUB_OUTPUT; its
//    nightly cron runs hours late) and exits. Preseason games (all_games.is_preseason)
//    are polled the same way but never finalized: they don't count anywhere.
//
// Overlapping hourly launches are serialized by the workflow's concurrency
// group, so a later launch just finds the game already final and exits. A run
// that hits its time limit mid-game asks the workflow for a successor
// (continue=true in $GITHUB_OUTPUT) rather than trusting the next hourly cron.
// So does a run that sees new runner code on main (mainHasNewRunnerCode, checked
// every 2 minutes while sleeping and polling), so a fix merged during a game
// reaches it within minutes — mid-game at the next break in play
// (handOffMomentOk), since the successor takes ~45 s to boot.

import { execFile } from 'node:child_process';
import { appendFileSync } from 'node:fs';

import { sql } from './lib/db.js';
import { findLiveCandidates, type LiveCandidate } from './lib/live-cycle.js';
import { espnRulesOutGame, fetchJsonStrict } from './lib/espn-gate.js';
import { idleSleepMs, preTipHandoffAt } from './lib/runner-chain.js';
import { createPoller } from './lib/live-poller.js';
import { nbaPollerDeps } from './lib/live-deps.js';
import type { Publisher } from './lib/live-publish.js';
import { loadLiveSeq, loadModelContext } from './lib/live-store.js';
import { finalizeGame } from './lib/finalize.js';
import {
  CODE_CHECK_MS,
  decideGameNightAction,
  FINAL_SAVE_MAX_ATTEMPTS,
  finalizeRetryDelay,
  handOffMomentOk,
  mainHasNewRunnerCode,
  escapeAnnotation,
  insightsFailureAnnotation,
  pregameRefreshDue,
  runnerLogLine,
  shouldRunPregame,
} from './lib/game-night-logic.js';
import { ingestGamePbp } from './lib/pbp/ingest.js';
import { insightsAtFinal, pregameAtStart } from './lib/insights/engine/hooks.js';

const LEAD_MINUTES = Number(process.env.GAME_NIGHT_LEAD_MINUTES ?? 300);
const PRE_TIP_MS = 10 * 60_000;
// Stop before the workflow's timeout so the job ends cleanly; a successor run
// picks the game back up (see requestSuccessor).
const MAX_RUNTIME_MS = Number(process.env.GAME_NIGHT_MAX_MINUTES ?? 330) * 60_000;
// Scoreboard hasn't listed the game for this long after tip → give up.
const NOT_LISTED_GIVE_UP_MS = 30 * 60_000;

const startedAt = Date.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Best-effort: give a queued hub publish a chance to go out before the
// process exits, but never let a stuck hub delay shutdown indefinitely.
async function flushHub(hub: Publisher | null): Promise<void> {
  if (!hub) return;
  await Promise.race([hub.flush(), sleep(5_000)]);
}

/** Set a step output for the workflow (no-op outside GitHub Actions). */
function setOutput(key: 'continue' | 'postgame'): void {
  const out = process.env.GITHUB_OUTPUT;
  if (out) appendFileSync(out, `${key}=true\n`);
}

/** Tell the workflow to dispatch another run that continues this game. */
const requestSuccessor = () => setOutput('continue');

const git = (args: string[]) =>
  new Promise<number>((resolve) => {
    execFile('git', args, { timeout: 30_000 }, (err) => resolve(err ? (typeof err.code === 'number' ? err.code : -1) : 0));
  });

/** True (and a successor requested) when main has runner code this run lacks. Only on a main run in Actions. */
async function handOffIfMainMoved(): Promise<boolean> {
  if (process.env.GITHUB_ACTIONS !== 'true' || process.env.GITHUB_REF_NAME !== 'main') return false;
  if (!(await mainHasNewRunnerCode(git))) return false;
  console.warn('[game-night] main has new runner code; handing the game to a successor run on it.');
  requestSuccessor();
  return true;
}

/**
 * Finalizes the game, retrying every 15 minutes while the run has time: the
 * NBA often refuses box scores for a while after the buzzer, and ESPN (the
 * fallback, see lib/finalize.ts) can take a few minutes to post its final. Out of time is
 * a warning, not a failure — the nightly post-game pipeline finalizes any
 * game still without box scores.
 */
async function finalizeWithRetries(gameDbId: string, nbaGameId: string): Promise<boolean> {
  for (;;) {
    try {
      await finalizeGame(gameDbId, nbaGameId);
      return true;
    } catch (err) {
      const msg = (err as Error).message;
      const delay = finalizeRetryDelay(Date.now() - startedAt, MAX_RUNTIME_MS);
      if (delay === null) {
        console.log(`::warning title=Game not finalized::${escapeAnnotation(msg)} — the nightly post-game pipeline will finalize it.`);
        return false;
      }
      console.warn(`[game-night] Finalization failed (${msg}); retrying in ${delay / 60_000} min.`);
      await sleep(delay);
    }
  }
}

/**
 * Pregame insights for the next game. Never throws (the hook reports failure);
 * skipped for preseason games and once tip has passed. Returns when it ran, or
 * null when it didn't, so a skipped pass never schedules a refresh.
 */
async function runPregame(candidate: LiveCandidate, tip: Date | null): Promise<number | null> {
  if (!shouldRunPregame({ isPreseason: candidate.is_preseason }, tip?.getTime() ?? null, Date.now())) return null;
  const r = await pregameAtStart((m) => console.log(runnerLogLine(m)));
  const failed = insightsFailureAnnotation('Pregame insights failed', r);
  if (failed) console.log(failed);
  else console.log(`[game-night] Pregame insights: ${r.message}`);
  return Date.now();
}

/** The game to run, if one is in the window. ESPN first, so a launch with no game near never wakes the database. */
async function findGame(): Promise<LiveCandidate | null> {
  if (process.env.GAME_NIGHT_SKIP_ESPN_GATE !== '1' && (await espnRulesOutGame(Date.now(), LEAD_MINUTES, fetchJsonStrict))) {
    return null;
  }
  const [candidate] = await findLiveCandidates(sql, LEAD_MINUTES);
  return candidate ?? null;
}

/** Sleeps `ms`, checking for new runner code on main; true when this run handed off. */
async function sleepWatchingMain(ms: number): Promise<boolean> {
  for (let end = Date.now() + ms, left = ms; left > 0; left = end - Date.now()) {
    await sleep(Math.min(left, CODE_CHECK_MS));
    if (await handOffIfMainMoved()) return true;
  }
  return false;
}

async function main(): Promise<void> {
  // Wait here until a game enters the window, re-checking hourly; near the
  // time limit, hand off to a successor so some run is always waiting
  // (scripts/lib/runner-chain.ts — GitHub drops most scheduled launches).
  let candidate = await findGame();
  while (!candidate) {
    const ms = idleSleepMs(startedAt, MAX_RUNTIME_MS, Date.now());
    if (ms === null) {
      console.log('[game-night] No Clippers game near; handing the watch to a successor run.');
      requestSuccessor();
      return;
    }
    console.log(`[game-night] No Clippers game in the window; checking again in ${Math.round(ms / 60_000)} min.`);
    if (await sleepWatchingMain(ms)) return;
    candidate = await findGame();
  }
  const tip = candidate.start_time_utc ? new Date(candidate.start_time_utc) : null;
  console.log(
    `[game-night] Game ${candidate.nba_game_id} (row ${candidate.game_id}), tip ${tip?.toISOString() ?? 'unknown'}`
  );
  // A run that would run out of time during the game hands off before tip.
  const handOffAt = tip ? preTipHandoffAt(startedAt, MAX_RUNTIME_MS, tip.getTime()) : null;
  if (handOffAt !== null) {
    console.log(`[game-night] Not enough time left for the whole game; a successor takes over at ${new Date(handOffAt).toISOString()}.`);
  }
  let lastPregameAt = await runPregame(candidate, tip);

  if (tip) {
    const wait = tip.getTime() - PRE_TIP_MS - Date.now();
    if (wait > 0) {
      console.log(`[game-night] Sleeping ${Math.round(wait / 60_000)} min until 10 min before tip.`);
      for (let left = wait; left > 0; left = tip.getTime() - PRE_TIP_MS - Date.now()) {
        if (handOffAt !== null && Date.now() >= handOffAt) {
          console.log('[game-night] Handing the game to a successor run before tip, so it starts with a full time budget.');
          requestSuccessor();
          return;
        }
        await sleep(Math.min(left, CODE_CHECK_MS, handOffAt !== null ? Math.max(handOffAt - Date.now(), 1_000) : Infinity));
        if (await handOffIfMainMoved()) return;
        if (pregameRefreshDue(Date.now(), tip.getTime(), lastPregameAt)) lastPregameAt = await runPregame(candidate, tip);
      }
    }
  }

  await pollLoop(candidate, tip);
}

async function pollLoop(candidate: LiveCandidate, tip: Date | null): Promise<void> {
  const initialSeq = await loadLiveSeq(sql, candidate.game_id);
  const deps = nbaPollerDeps(sql, candidate.game_id, candidate.nba_game_id);
  // Best-effort: without it the runner uses home court and the default σ.
  const model = await loadModelContext(sql, candidate.game_id).catch((err: unknown) => {
    console.warn(`[game-night] Model inputs unavailable, using defaults: ${(err as Error).message}`);
    return null;
  });
  if (model) {
    console.log(
      `[game-night] Win prob: E ${model.expected} (${model.expectedSource}), σ ${model.sigma}` +
        `${model.calibration ? '' : ' (default)'}; usual minutes for ${Object.keys(model.usualMin).length} players`
    );
  }
  const poller = createPoller(candidate.nba_game_id, tip?.getTime() ?? null, deps, initialSeq, model ?? undefined);
  let notListedSince: number | null = null;
  let saves = 0;
  let finalAttempts = 0;

  let codeCheckedAt = Date.now();
  // Set once main has new runner code; the hand-off itself waits for a break
  // in play (handOffMomentOk) so fans never see the successor's boot gap.
  let handOffPending = false;
  let failures = 0;
  while (Date.now() - startedAt < MAX_RUNTIME_MS) {
    if (!handOffPending && Date.now() - codeCheckedAt >= CODE_CHECK_MS) {
      codeCheckedAt = Date.now();
      handOffPending = await mainHasNewRunnerCode(git);
      if (handOffPending) console.log('[game-night] main has new runner code; handing off at the next break in play.');
    }
    const r = await poller.tick();
    failures = r.status === 'error' ? failures + 1 : 0;
    if (handOffPending && !r.final && handOffMomentOk(r.phase, failures)) {
      console.warn(`[game-night] Handing the game to a successor run on main's new code (${r.phase ?? r.status}).`);
      requestSuccessor();
      await flushHub(deps.hub);
      return;
    }

    if (r.status === 'not_on_scoreboard') {
      // The CDN scoreboard rolls over mid-morning ET; before tip the game can
      // legitimately be missing for a while. Long after tip, stop.
      notListedSince ??= Date.now();
      const pastTip = !tip || Date.now() > tip.getTime();
      if (pastTip && Date.now() - notListedSince > NOT_LISTED_GIVE_UP_MS) {
        console.warn('[game-night] Game not on the scoreboard for 30 min after tip. Stopping.');
        await flushHub(deps.hub);
        requestSuccessor(); // keep the chain going
        return;
      }
    } else if (r.status === 'ok') {
      notListedSince = null;
    }

    if (r.saved && r.doc) {
      saves++;
      if (saves === 1 || saves % 50 === 0 || r.final) {
        const d = r.doc;
        console.log(
          `[game-night] seq ${d.seq} ${d.status_text} ${d.away_score}-${d.home_score} ` +
            `Q${d.period} ${d.clock} · ${r.phase} next ${r.delayMs}ms`
        );
      }
    }

    // Only finalize on a FINAL tick whose save actually succeeded (or after
    // FINAL_SAVE_MAX_ATTEMPTS unsaved final ticks) — otherwise live_state would
    // be left on the pre-buzzer doc. See scripts/lib/game-night-logic.ts.
    const decision = decideGameNightAction(
      { final: r.final, saved: r.saved, hasDoc: r.doc !== null, delayMs: r.delayMs },
      finalAttempts
    );
    finalAttempts = decision.finalAttempts;

    if (decision.action.type === 'finalize') {
      // Guaranteed by decideGameNightAction: it only returns 'finalize' when hasDoc was true.
      const finalDoc = r.doc!;
      if (decision.action.forced) {
        console.warn(
          `[game-night] Final tick's save never succeeded after ${finalAttempts} attempts; finalizing anyway.`
        );
      }
      // Preseason games are live-page only: no box scores, play-by-play or
      // stats (live_state already marked the all_games row final).
      if (candidate.is_preseason) {
        console.log('[game-night] Final (preseason). Nothing to finalize.');
        await flushHub(deps.hub);
        return;
      }
      console.log('[game-night] Final. Finalizing…');
      await flushHub(deps.hub);
      if (await finalizeWithRetries(candidate.game_id, finalDoc.nba_game_id)) {
        await sql`
          INSERT INTO app_kv (key, value, updated_at)
          VALUES ('pipeline:last_sync_at', ${sql.json(new Date().toISOString())}, now())
          ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
        `;
        console.log('[game-night] Finalization complete.');
        setOutput('postgame');
        // Play-by-play → game flow / period / clutch tables, so postgame
        // insights can run minutes after the buzzer. Non-fatal: the nightly
        // pipeline picks up any game without a game_flow row.
        try {
          const pbp = await ingestGamePbp(candidate.game_id);
          const detail = pbp.status === 'ok'
            ? `${pbp.events} events`
            : pbp.status === 'incomplete'
              ? `feed incomplete (${pbp.got.home}-${pbp.got.away}, final ${pbp.expected.home}-${pbp.expected.away}); not written`
              : 'not available yet';
          console.log(`[game-night] Play-by-play: ${detail}`);
        } catch (err) {
          console.error(`[game-night] Play-by-play ingest failed: ${(err as Error).message}`);
        }
        // Postgame insights minutes after the buzzer (spec §5.1), then a pregame
        // pass so Up Next moves to the next game now. Neither throws or hangs
        // (5 min cap each); the post-game workflow re-runs every surface once
        // the league syncs.
        const insights = await insightsAtFinal(
          candidate.game_id, { isPreseason: candidate.is_preseason }, (m) => console.log(runnerLogLine(m))
        );
        for (const [title, r] of [['Postgame', insights.postgame], ['Pregame', insights.pregame]] as const) {
          const failed = insightsFailureAnnotation(`${title} insights failed`, r);
          if (failed) console.log(failed);
          else console.log(`[game-night] ${title} insights: ${r.message}`);
        }
      }
      // Keep the chain going: a successor waits for the next game.
      requestSuccessor();
      return;
    }

    if (r.final) {
      console.warn(
        `[game-night] Final tick's save failed (attempt ${finalAttempts}/${FINAL_SAVE_MAX_ATTEMPTS}); ` +
          `retrying in ${decision.action.sleepMs}ms.`
      );
    }

    await sleep(decision.action.sleepMs);
  }
  console.warn('[game-night] Max runtime reached; a successor run continues the game.');
  requestSuccessor();
  await flushHub(deps.hub);
}

main()
  .then(() => sql.end({ timeout: 5 }))
  .catch(async (err) => {
    console.error('[game-night] Failed:', err);
    await sql.end({ timeout: 5 }).catch(() => {});
    process.exit(1);
  });
