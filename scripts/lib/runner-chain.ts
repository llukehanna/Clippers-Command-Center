// When a game-night run should hand off to a successor run. Pure.
//
// GitHub runs only ~2–3 of the workflow's 15 hourly scheduled launches a day,
// at random and often hours late, so a game was only caught when one happened
// to land in the hours before tip (the Dec 1 game wasn't). Runs therefore form
// a chain: each one, before its time limit, dispatches its successor through
// workflow_dispatch (which GitHub doesn't drop), so some run is always waiting.
// The hourly cron stays as a backup that restarts a broken chain.
//
// A successor boots in ~1–3 minutes, so hand-offs belong before tip, never in
// the game: a run that wouldn't have a whole game's worth of time left at tip
// hands off well before it, and the successor starts the game with its full
// budget.

/** Polling starts this long before tip (scripts/game-night.ts PRE_TIP_MS). */
export const PRE_TIP_MS = 10 * 60_000;
/** Time a run needs from 10 min before tip: a long overtime game, finalizing and postgame insights. */
export const GAME_BUDGET_MS = 4 * 60 * 60_000;
/** A pre-tip hand-off happens this long before tip, leaving the successor time to boot. */
export const HANDOFF_BEFORE_TIP_MS = 40 * 60_000;
/** An idle run (no game near) re-checks this often. */
export const IDLE_CHECK_MS = 60 * 60_000;
/** An idle run hands off this long before its time limit. */
export const IDLE_HANDOFF_MARGIN_MS = 10 * 60_000;
/** No run hands off sooner than this after starting, so a bug can't spin up runs in a loop. */
export const MIN_LIFETIME_MS = 20 * 60_000;

/** When the run's time limit is reached. */
export const deadline = (startedAt: number, maxRuntimeMs: number) => startedAt + maxRuntimeMs;

/**
 * For a run waiting on a game that tips at `tip`: null when it has time for
 * the whole game, else the moment to hand off (never before MIN_LIFETIME_MS).
 */
export function preTipHandoffAt(startedAt: number, maxRuntimeMs: number, tip: number): number | null {
  const pollStart = tip - PRE_TIP_MS;
  if (deadline(startedAt, maxRuntimeMs) - pollStart >= GAME_BUDGET_MS) return null;
  return Math.max(tip - HANDOFF_BEFORE_TIP_MS, startedAt + MIN_LIFETIME_MS);
}

/**
 * For an idle run at `now`: how long to sleep before checking for a game
 * again, or null when it's time to hand off to a successor instead.
 */
export function idleSleepMs(startedAt: number, maxRuntimeMs: number, now: number): number | null {
  const handOffAt = Math.max(deadline(startedAt, maxRuntimeMs) - IDLE_HANDOFF_MARGIN_MS, startedAt + MIN_LIFETIME_MS);
  const left = handOffAt - now;
  if (left <= 0) return null;
  return Math.min(IDLE_CHECK_MS, left);
}
