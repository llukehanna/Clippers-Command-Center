// When a manual game-night fallback run should hand off to a successor run.
// Pure. (Live polling normally runs on Cloudflare, workers/live-hub; the idle
// chain of runs that used to wait for every game is gone.)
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
