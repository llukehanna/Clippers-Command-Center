// scripts/lib/odds-line.ts
// Whether a provider line equals the stored snapshot. Pure.
// odds_snapshots stores spreads and totals as REAL (float4), so those compare
// at float4 precision; moneylines are integers.
import type { OddsSnapshot } from '../../src/lib/types/odds.js';

export type OddsLine = Omit<OddsSnapshot, 'captured_at'>;

const sameReal = (a: number | null, b: number | null) =>
  a === null || b === null ? a === b : Math.fround(a) === Math.fround(b);

/** True when `stored` (the newest snapshot, or undefined for none) already holds `line`. */
export function sameLine(stored: OddsLine | undefined, line: OddsLine): boolean {
  if (!stored) return false;
  return (
    sameReal(stored.spread_home, line.spread_home) &&
    sameReal(stored.spread_away, line.spread_away) &&
    sameReal(stored.total_points, line.total_points) &&
    stored.moneyline_home === line.moneyline_home &&
    stored.moneyline_away === line.moneyline_away
  );
}
