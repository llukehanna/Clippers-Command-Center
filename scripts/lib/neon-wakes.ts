// Estimates Neon compute wake-ups from GitHub Actions run intervals. Neon
// suspends after ~5 idle minutes, so runs whose gap is within that window
// share one wake. Runner wall time over-approximates DB time: compare only
// before against after.

export const NEON_IDLE_MS = 5 * 60_000;

/** Workflow `name:` values that touch the DB (game-night idle runs never do). */
export const DB_WORKFLOWS: readonly string[] = [
  'Sync Media',
  'Sync Odds',
  'Sync Schedule',
  'Sync Franchise Moves',
  'Sync Franchise Contracts',
  'Post-Game Pipeline',
  'Deploy app',
];

export interface Interval {
  start: number;
  end: number;
}

/** The first start time of each wake, in order. */
function wakeStarts(intervals: Interval[], idleMs: number): number[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const starts: number[] = [];
  let wakeEnd = -Infinity;
  for (const iv of sorted) {
    if (iv.start <= wakeEnd + idleMs) {
      wakeEnd = Math.max(wakeEnd, iv.end);
    } else {
      starts.push(iv.start);
      wakeEnd = iv.end;
    }
  }
  return starts;
}

export function countWakes(intervals: Interval[], idleMs = NEON_IDLE_MS): number {
  return wakeStarts(intervals, idleMs).length;
}

/** Wakes per UTC `YYYY-MM-DD` of each wake's first start. */
export function wakesByDay(intervals: Interval[], idleMs = NEON_IDLE_MS): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of wakeStarts(intervals, idleMs)) {
    const day = new Date(s).toISOString().slice(0, 10);
    out[day] = (out[day] ?? 0) + 1;
  }
  return out;
}
