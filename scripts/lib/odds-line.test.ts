import { describe, expect, it } from 'vitest';
import { sameLine, type OddsLine } from './odds-line';

const line: OddsLine = { spread_home: -3.5, spread_away: 3.5, moneyline_home: -150, moneyline_away: 130, total_points: 220.5 };

describe('sameLine', () => {
  it('is false with no stored snapshot', () => {
    expect(sameLine(undefined, line)).toBe(false);
  });

  it('is true for the same line, and compares REAL columns at float4 precision', () => {
    expect(sameLine({ ...line }, line)).toBe(true);
    // A REAL 220.1 reads back as 220.10000610351562.
    expect(sameLine({ ...line, total_points: Math.fround(220.1) }, { ...line, total_points: 220.1 })).toBe(true);
  });

  it('is false when any market moved, appeared or disappeared', () => {
    expect(sameLine(line, { ...line, spread_home: -4 })).toBe(false);
    expect(sameLine(line, { ...line, moneyline_away: 135 })).toBe(false);
    expect(sameLine(line, { ...line, total_points: null })).toBe(false);
    expect(sameLine({ ...line, moneyline_home: null }, line)).toBe(false);
  });
});
