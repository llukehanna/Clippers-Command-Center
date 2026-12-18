// workers/live-hub/src/live-poller.ts
// The game-night live poller on Cloudflare (replaces the GitHub Actions runner
// in scripts/game-night.ts, which stays as a manual fallback). One Durable
// Object, "lac", drives one Clippers game at a time with alarms:
//
//   arm()   cron-hub POSTs /arm hourly (20 past, 15:00–05:59 UTC). The Worker
//           asks ESPN's scoreboard first (no database); only with a Clippers
//           game within 5 h does the object look it up in Neon and store it.
//           Re-arming an armed game is a no-op that also restarts a dead alarm.
//   alarm   tip − 75 min: dispatch the pregame insights refresh (game-night.yml,
//           mode=pregame). Tip − 10 min onward: one poller tick per alarm with
//           the adaptive cadence (scripts/lib/live-cadence.ts, 2–30 s), writing
//           live_state and publishing to the GameRoom of this same Worker.
//   final   once the final state is saved (decideGameNightAction), dispatch
//           post-game.yml exactly once per game (a stored flag), then stop.
//
// The poller, its Neon connection and its cached feeds live in memory between
// alarms. The open connection keeps the object out of hibernation, so it stays
// resident through the game; after any restart the next alarm rebuilds it from
// live_state's seq, like a successor runner did.

import { DurableObject } from 'cloudflare:workers';
import postgres from 'postgres';

import { createPoller, type Poller, type PollerDeps } from '../../../scripts/lib/live-poller';
import { espnFeeds, fallbackFeeds, nbaFeeds, type EspnFeeds } from '../../../scripts/lib/live-deps';
import { createPublisher, saveThenPublish, type Publisher } from '../../../scripts/lib/live-publish';
import { loadLiveSeq, loadModelContext, saveLiveMoment, saveLiveState } from '../../../scripts/lib/live-store';
import { findLiveCandidates } from '../../../scripts/lib/live-cycle';
import { PAST_WINDOW_MS } from '../../../scripts/lib/espn-gate';
import { decideGameNightAction, PREGAME_REFRESH_LEAD_MS } from '../../../scripts/lib/game-night-logic';
import type { LiveMessage } from '../../../src/lib/live/protocol';
import { gameKey } from './keys';

type Sql = ReturnType<typeof postgres>;

/** Same window as the GitHub runner: games tipping within 5 hours. */
export const LEAD_MINUTES = 300;
export const PRE_TIP_MS = 10 * 60_000;
/** Scoreboard hasn't listed the game for this long after tip → give up. */
export const NOT_LISTED_GIVE_UP_MS = 30 * 60_000;
/** Not final this long after tip → give up (the nightly post-game finalizes). */
export const MAX_AFTER_TIP_MS = 6 * 60 * 60_000;
/** A tick that threw (outside the poller's own error handling) retries after this. */
export const ERROR_RETRY_MS = 15_000;
export const DISPATCH_RETRY_MS = 60_000;
export const DISPATCH_MAX_ATTEMPTS = 30;
const HUB_FLUSH_MS = 3_000;
/**
 * An idle object hibernates after ~10 s and loses the in-memory poller (seen
 * on 30 s pregame/halftime gaps: every alarm rebuilt it, re-reading Neon). A
 * pending timer makes it non-hibernatable, so while a game is armed for
 * polling one spans the gap to the next alarm (billed as duration, budgeted).
 */
const KEEP_WARM_SLACK_MS = 5_000;
/** Longer gaps (before tip − 10 min) may hibernate: nothing is in memory yet. */
const KEEP_WARM_MAX_MS = 2 * 60_000;
/** Connection kept between alarms (ticks are at most ~60 s apart). */
const DB_IDLE_TIMEOUT_S = 120;

export interface GameRecord {
  gameDbId: string;
  nbaGameId: string;
  tipMs: number | null;
  isPreseason: boolean;
  /** Shadow: poll and publish to a separate room, write nothing, dispatch nothing. */
  shadow: boolean;
  armedAt: number;
  pregameDone?: boolean;
  /** A shadow run of a game not in all_games, from ESPN alone (no seq, no model inputs). */
  espn?: { home: string; away: string; date: string };
}

interface DispatchTask {
  workflow: 'post-game.yml' | 'game-night.yml';
  inputs?: Record<string, string>;
  /** Flag key set once GitHub accepted it, so a game never triggers it twice. */
  onceKey: string;
  attempts: number;
}

export interface TickSummary {
  at: string;
  status: string;
  phase: string | null;
  seq: number | null;
  saved: boolean;
  final: boolean;
  delayMs: number;
  score: string | null;
  ms: number;
}

export type ArmResult =
  | { state: 'none' }
  | { state: 'done'; gameDbId: string }
  | { state: 'armed'; game: GameRecord; alarm: number | null };

interface Runtime {
  gameDbId: string;
  espn: EspnFeeds;
  /** Set by an alarm that only fetched and converted a changed summary; the next alarm builds. */
  prefetched: boolean;
  sql: Sql;
  poller: Poller;
  hub: Publisher;
  finalAttempts: number;
  notListedSince: number | null;
  saves: number;
}

/** The game this object last took to the end, kept so a later arm() can answer without Neon. */
export interface LastDone {
  gameDbId: string;
  /** Tip time, or when the game finished when the tip was unknown. */
  atMs: number;
}

/**
 * Whether arm() can answer "done" without querying Neon. After a final, ESPN
 * still lists the game in /arm's window (tipped in the last 4 h), so every
 * hourly arm used to wake the database only to find the same game. While
 * that game is inside the window, no other Clippers game can be: findLiveCandidates
 * looks 4 h back and LEAD_MINUTES ahead, and the Clippers never tip twice
 * within those ~9 hours.
 */
export function finishedRecently(last: LastDone | undefined, now: number): last is LastDone {
  return last !== undefined && now - last.atMs <= PAST_WINDOW_MS;
}

/** When the object should next act for a game, and what it does then. */
export function planWake(g: Pick<GameRecord, 'tipMs' | 'isPreseason' | 'shadow' | 'pregameDone'>, now: number): {
  at: number;
  step: 'pregame' | 'poll';
} {
  if (g.tipMs === null) return { at: now, step: 'poll' };
  const pollAt = g.tipMs - PRE_TIP_MS;
  if (!g.pregameDone && !g.isPreseason && !g.shadow && now < pollAt) {
    return { at: Math.max(now, g.tipMs - PREGAME_REFRESH_LEAD_MS), step: 'pregame' };
  }
  return { at: Math.max(now, pollAt), step: 'poll' };
}

/** The shadow run's hub room: same game, a key no real game id uses. */
export const shadowRoomKey = (key: string) => String(9_000_000_000 + Number(key));

export type DispatchOutcome = 'sent' | 'no-token' | 'failed';

export async function dispatchWorkflow(
  env: Pick<Env, 'GH_REPO'> & { GH_DISPATCH_TOKEN?: string },
  workflow: string,
  inputs: Record<string, string> | undefined,
  fetchFn: typeof fetch = fetch
): Promise<{ outcome: DispatchOutcome; detail: string }> {
  if (!env.GH_DISPATCH_TOKEN) return { outcome: 'no-token', detail: 'GH_DISPATCH_TOKEN is not set' };
  try {
    const res = await fetchFn(`https://api.github.com/repos/${env.GH_REPO}/actions/workflows/${workflow}/dispatches`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'ccc-live-hub',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(inputs ? { ref: 'main', inputs } : { ref: 'main' }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = (await res.text()).slice(0, 200);
    return res.status === 204 ? { outcome: 'sent', detail: '204' } : { outcome: 'failed', detail: `${res.status} ${text}` };
  } catch (err) {
    return { outcome: 'failed', detail: (err as Error).message };
  }
}

const log = (msg: string) => console.log(`[poller] ${msg}`);

export class LivePoller extends DurableObject<Env> {
  private run: Runtime | null = null;
  /** A runtime under construction: the cold start is spread over alarms (CPU per invocation). */
  private building: {
    gameDbId: string;
    sql: Sql;
    connected?: boolean;
    seq?: number; // undefined until loaded
    model?: Awaited<ReturnType<typeof loadModelContext>>; // undefined until loaded
    espn?: EspnFeeds;
    primed?: boolean;
  } | null = null;
  private last: TickSummary | null = null;
  private keepWarm: ReturnType<typeof setTimeout> | null = null;

  private newSql(): Sql {
    return postgres(this.env.HYPERDRIVE_LIVE.connectionString, {
      max: 1,
      idle_timeout: DB_IDLE_TIMEOUT_S,
      connect_timeout: 10,
      // No array types are used; skips a pg_type query and its parse on every
      // connect (CPU the cold start can't spare).
      fetch_types: false,
    });
  }

  // ── RPC ──────────────────────────────────────────────────────────────────

  /** Called hourly (via /arm) once ESPN shows a Clippers game near. */
  async arm(): Promise<ArmResult> {
    const now = Date.now();
    const current = await this.ctx.storage.get<GameRecord>('game');
    if (current) {
      // Watchdog: an armed game always has an alarm.
      let alarm = await this.ctx.storage.getAlarm();
      if (alarm === null) {
        alarm = planWake(current, now).at;
        await this.ctx.storage.setAlarm(alarm);
        log(`re-armed game ${current.gameDbId}: no alarm was set`);
      }
      return { state: 'armed', game: current, alarm };
    }
    const last = await this.ctx.storage.get<LastDone>('last-done');
    if (finishedRecently(last, now)) return { state: 'done', gameDbId: last.gameDbId };
    const sql = this.run?.sql ?? this.newSql();
    let candidate;
    try {
      [candidate] = await findLiveCandidates(sql, LEAD_MINUTES);
    } finally {
      if (sql !== this.run?.sql) await sql.end({ timeout: 5 });
    }
    if (!candidate) return { state: 'none' };
    if (await this.ctx.storage.get(`done:${candidate.game_id}`)) return { state: 'done', gameDbId: candidate.game_id };
    const game: GameRecord = {
      gameDbId: candidate.game_id,
      nbaGameId: candidate.nba_game_id,
      tipMs: candidate.start_time_utc ? new Date(candidate.start_time_utc).getTime() : null,
      isPreseason: candidate.is_preseason,
      shadow: false,
      armedAt: now,
    };
    return this.store(game, now);
  }

  /**
   * A shadow run of any ESPN game (not in all_games): polls, publishes to a
   * shadow room and writes nothing. Measures the poller on nights the
   * Clippers don't play.
   */
  async startEspn(opts: { eventId: string; home: string; away: string; date: string }): Promise<ArmResult> {
    const now = Date.now();
    await this.closeRun();
    return this.store(
      {
        gameDbId: `espn-${opts.eventId}`,
        nbaGameId: opts.eventId,
        tipMs: null,
        isPreseason: false,
        shadow: true,
        armedAt: now,
        pregameDone: true,
        espn: { home: opts.home, away: opts.away, date: opts.date },
      },
      now
    );
  }

  /** Manual start for one game row (any team), e.g. a shadow run beside the runner. */
  async start(opts: { gameDbId: string; shadow: boolean }): Promise<ArmResult> {
    const now = Date.now();
    const sql = this.newSql();
    try {
      const [row] = await sql<{ nba_game_id: string; start_time_utc: Date | null; is_preseason: boolean }[]>`
        SELECT nba_game_id::text, start_time_utc, is_preseason FROM all_games WHERE game_id = ${opts.gameDbId}::bigint
      `;
      if (!row) throw new Error(`game ${opts.gameDbId} not found`);
      await this.closeRun();
      return this.store(
        {
          gameDbId: opts.gameDbId,
          nbaGameId: row.nba_game_id,
          tipMs: row.start_time_utc ? new Date(row.start_time_utc).getTime() : null,
          isPreseason: row.is_preseason,
          shadow: opts.shadow,
          armedAt: now,
          // A manual start polls now-ish; it never dispatches the pregame refresh.
          pregameDone: true,
        },
        now
      );
    } finally {
      await sql.end({ timeout: 5 });
    }
  }

  /** Kill switch: forget the game and stop polling (dispatches still pending stay). */
  async stop(): Promise<{ stopped: GameRecord | null }> {
    const game = (await this.ctx.storage.get<GameRecord>('game')) ?? null;
    await this.ctx.storage.delete('game');
    await this.closeRun();
    if (!(await this.ctx.storage.get('dispatch'))) await this.ctx.storage.deleteAlarm();
    return { stopped: game };
  }

  async status(): Promise<Record<string, unknown>> {
    return {
      game: (await this.ctx.storage.get<GameRecord>('game')) ?? null,
      alarm: await this.ctx.storage.getAlarm(),
      dispatch: (await this.ctx.storage.get<DispatchTask>('dispatch')) ?? null,
      inMemory: this.run !== null,
      building: this.building !== null,
      saves: this.run?.saves ?? 0,
      last: this.last,
    };
  }

  private async store(game: GameRecord, now: number): Promise<ArmResult> {
    await this.ctx.storage.put('game', game);
    const { at } = planWake(game, now);
    await this.ctx.storage.setAlarm(at);
    log(`armed game ${game.gameDbId} (${game.nbaGameId}), tip ${game.tipMs ? new Date(game.tipMs).toISOString() : 'unknown'}${game.shadow ? ', shadow' : ''}; first alarm ${new Date(at).toISOString()}`);
    return { state: 'armed', game, alarm: at };
  }

  // ── Alarm ────────────────────────────────────────────────────────────────

  async alarm(): Promise<void> {
    let next: number | null = null;
    const soonest = (t: number | null) => {
      if (t !== null) next = next === null ? t : Math.min(next, t);
    };
    try {
      soonest(await this.runDispatch());
      soonest(await this.runGame());
    } catch (err) {
      // Never let the chain die on a bug: try again shortly.
      log(`alarm failed: ${(err as Error).stack ?? (err as Error).message}`);
      soonest(Date.now() + ERROR_RETRY_MS);
    }
    if (next !== null) await this.ctx.storage.setAlarm(next);
    if (this.keepWarm !== null) clearTimeout(this.keepWarm);
    this.keepWarm = null;
    const gap = next === null ? null : (next as number) - Date.now();
    if ((this.run || this.building) && gap !== null && gap <= KEEP_WARM_MAX_MS) {
      this.keepWarm = setTimeout(() => (this.keepWarm = null), gap + KEEP_WARM_SLACK_MS);
    }
  }

  /** A pending GitHub dispatch; returns when to retry, or null when none is left. */
  private async runDispatch(): Promise<number | null> {
    const task = await this.ctx.storage.get<DispatchTask>('dispatch');
    if (!task) return null;
    if (await this.ctx.storage.get(task.onceKey)) {
      await this.ctx.storage.delete('dispatch');
      return null;
    }
    const r = await dispatchWorkflow(this.env, task.workflow, task.inputs);
    if (r.outcome === 'sent') {
      await this.ctx.storage.put(task.onceKey, Date.now());
      await this.ctx.storage.delete('dispatch');
      log(`dispatched ${task.workflow}${task.inputs ? ` ${JSON.stringify(task.inputs)}` : ''}`);
      return null;
    }
    const attempts = task.attempts + 1;
    if (r.outcome === 'no-token' || attempts >= DISPATCH_MAX_ATTEMPTS) {
      console.warn(`[poller] ${task.workflow} not dispatched (${r.detail}); the nightly cron-hub run covers it.`);
      await this.ctx.storage.delete('dispatch');
      return null;
    }
    console.warn(`[poller] ${task.workflow} dispatch failed (${r.detail}); retry ${attempts}/${DISPATCH_MAX_ATTEMPTS} in 60 s.`);
    await this.ctx.storage.put('dispatch', { ...task, attempts });
    return Date.now() + DISPATCH_RETRY_MS;
  }

  private async queueDispatch(task: Omit<DispatchTask, 'attempts'>): Promise<number | null> {
    if (await this.ctx.storage.get(task.onceKey)) return null;
    await this.ctx.storage.put('dispatch', { ...task, attempts: 0 });
    return this.runDispatch();
  }

  /** The armed game's step; returns the next alarm time, or null when the game is over. */
  private async runGame(): Promise<number | null> {
    const game = await this.ctx.storage.get<GameRecord>('game');
    if (!game) return null;
    const now = Date.now();
    const plan = planWake(game, now);
    if (plan.at > now + 1_000) return plan.at;

    if (plan.step === 'pregame') {
      const retry = await this.queueDispatch({
        workflow: 'game-night.yml',
        inputs: { mode: 'pregame' },
        onceKey: `pregame-sent:${game.gameDbId}`,
      });
      const updated = { ...game, pregameDone: true };
      await this.ctx.storage.put('game', updated);
      const at = planWake(updated, Date.now()).at;
      return retry === null ? at : Math.min(retry, at);
    }

    const delay = await this.tick(game, now);
    return delay === null ? null : Date.now() + delay;
  }

  /** One poller tick; returns the delay before the next, or null when the game is done. */
  private async tick(game: GameRecord, now: number): Promise<number | null> {
    const run = await this.runtime(game);
    if (run === null) return 0; // another cold-start stage next alarm
    // A changed ESPN summary takes five alarms, back to back: fetch, half the
    // parse, the rest of it, convert, then build, save and publish the state.
    // A due scoreboard is fetched in an alarm before the tick that wants it.
    // Unchanged polls stay one alarm.
    const fetching = this.last?.phase !== 'FINAL';
    if (fetching && !run.prefetched) {
      const step = await run.espn.prefetch().catch(() => null);
      if (step) {
        run.prefetched = step === 'ready';
        if (game.shadow) log(`stage ${step}`);
        return 0;
      }
    }
    run.prefetched = false;
    const r = await run.poller.tick();
    // The hub publish is fire-and-forget inside the poller; let it land before
    // the alarm returns (I/O wait, not CPU).
    await Promise.race([run.hub.flush(), new Promise((res) => setTimeout(res, HUB_FLUSH_MS))]);
    if (r.saved) run.saves++;
    this.last = {
      at: new Date(now).toISOString(),
      status: r.status,
      phase: r.phase,
      seq: r.doc?.seq ?? null,
      saved: r.saved,
      final: r.final,
      delayMs: r.delayMs,
      score: r.doc ? `${r.doc.away_score}-${r.doc.home_score} Q${r.doc.period} ${r.doc.clock}` : null,
      ms: Date.now() - now,
    };
    if (r.saved && (run.saves === 1 || run.saves % 100 === 0 || r.final)) {
      log(`game ${game.gameDbId} seq ${r.doc?.seq} ${this.last.score} · ${r.phase} next ${r.delayMs}ms`);
    }

    if (r.status === 'not_on_scoreboard') {
      run.notListedSince ??= now;
      const pastTip = game.tipMs === null || now > game.tipMs;
      if (pastTip && now - run.notListedSince > NOT_LISTED_GIVE_UP_MS) {
        console.warn(`[poller] game ${game.gameDbId} not on the scoreboard for 30 min after tip; stopping.`);
        await this.finish(game, false);
        return null;
      }
    } else if (r.status === 'ok') {
      run.notListedSince = null;
    }
    if (!r.final && game.tipMs !== null && now - game.tipMs > MAX_AFTER_TIP_MS) {
      console.warn(`[poller] game ${game.gameDbId} still not final 6 h after tip; stopping.`);
      await this.finish(game, true);
      return null;
    }

    const decision = decideGameNightAction(
      { final: r.final, saved: r.saved, hasDoc: r.doc !== null, delayMs: r.delayMs },
      run.finalAttempts
    );
    run.finalAttempts = decision.finalAttempts;
    if (decision.action.type === 'continue') return decision.action.sleepMs;

    log(`game ${game.gameDbId} final${decision.action.forced ? ' (save never succeeded; finalizing anyway)' : ''}.`);
    await this.finish(game, true);
    if (!game.shadow && !game.isPreseason) {
      // Box scores, play-by-play, stats and insights minutes after the buzzer.
      const retry = await this.queueDispatch({ workflow: 'post-game.yml', onceKey: `postgame-sent:${game.gameDbId}` });
      if (retry !== null) return retry - Date.now();
    }
    return null;
  }

  private async finish(game: GameRecord, done: boolean): Promise<void> {
    if (done && !game.shadow) {
      await this.ctx.storage.put(`done:${game.gameDbId}`, Date.now());
      await this.ctx.storage.put('last-done', { gameDbId: game.gameDbId, atMs: game.tipMs ?? Date.now() } satisfies LastDone);
    }
    await this.ctx.storage.delete('game');
    await this.closeRun();
  }

  private async closeRun(): Promise<void> {
    const sqls = [this.run?.sql, this.building?.sql].filter((x): x is Sql => x !== undefined);
    this.run = null;
    this.building = null;
    for (const sql of sqls) await sql.end({ timeout: 5 }).catch(() => {});
  }

  /**
   * The in-memory poller, built in stages, one per alarm, so no invocation
   * does much of the cold start: (1) nothing but a fresh isolate's warm-up;
   * (2) connect; (3) read the seq; (4) model inputs; (5) the ESPN game
   * context, its players' names indexed a slice per alarm; (6) the poller. Null while building; the first tick gets
   * the next alarm.
   */
  private async runtime(game: GameRecord): Promise<Runtime | null> {
    if (this.run?.gameDbId === game.gameDbId) return this.run;
    const b = this.building?.gameDbId === game.gameDbId ? this.building : null;
    if (!b) {
      // A fresh isolate's first alarm pays for warming the code it runs, so
      // it does nothing else; connecting is an alarm of its own.
      await this.closeRun();
      this.building = { gameDbId: game.gameDbId, sql: this.newSql() };
      return null;
    }
    if (!b.connected) {
      await b.sql`SELECT 1`;
      b.connected = true;
      return null;
    }
    if (b.seq === undefined) {
      b.seq = game.espn ? 0 : await loadLiveSeq(b.sql, game.gameDbId);
      return null;
    }
    if (b.model === undefined) {
      b.model = game.espn ? null : await loadModelContext(b.sql, game.gameDbId).catch((err: unknown) => {
        log(`model inputs unavailable, using defaults: ${(err as Error).message}`);
        return null;
      });
      return null;
    }
    if (!b.primed) {
      const known = game.espn && { home: game.espn.home, away: game.espn.away, game_date: game.espn.date };
      b.espn ??= espnFeeds(b.sql, game.gameDbId, game.nbaGameId, Date.now, known || undefined);
      b.primed = await b.espn.prime();
      return null;
    }
    this.building = null;
    const { sql, seq: initialSeq = 0, model = null, espn } = b;
    if (!espn) throw new Error('espn feeds not built');
    const key = gameKey(game.nbaGameId);
    if (!key) throw new Error(`bad nba game id ${game.nbaGameId}`);
    const room = this.env.GAME_ROOM.getByName(game.shadow ? shadowRoomKey(key) : key);
    const hub = createPublisher({
      post: async (msg: LiveMessage) => {
        const res = await room.fetch('https://room/publish', { method: 'POST', body: JSON.stringify(msg) });
        if (!res.ok) throw new Error(`hub ${res.status}`);
      },
      now: Date.now,
      log,
    });
    // cdn.nba.com refuses every non-nba.com client (since Oct 2026): start on
    // ESPN unless LIVE_SOURCE=nba asks to try the CDN first.
    const feeds = fallbackFeeds(nbaFeeds, espn, this.env.LIVE_SOURCE !== 'nba', log);
    const deps: PollerDeps = {
      ...feeds,
      saveState: game.shadow
        ? async (doc) => void hub.publish(doc).catch(() => {})
        : (doc) => saveThenPublish(doc, (d) => saveLiveState(sql, game.gameDbId, d), hub),
      saveMoment: game.shadow ? async () => {} : (doc, reason) => saveLiveMoment(sql, game.gameDbId, doc, reason),
      now: Date.now,
      log,
    };
    const poller = createPoller(game.nbaGameId, game.tipMs, deps, initialSeq, model ?? undefined);
    log(`poller ready for game ${game.gameDbId} from seq ${initialSeq}${model ? '' : ' (default model)'}`);
    this.run = { gameDbId: game.gameDbId, espn, sql, poller, hub, finalAttempts: 0, notListedSince: null, saves: 0, prefetched: false };
    return null; // the first tick gets an alarm of its own
  }
}
