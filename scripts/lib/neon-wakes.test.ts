import { describe, it, expect } from 'vitest';
import { countWakes, wakesByDay } from './neon-wakes';

const m = (min: number) => Date.UTC(2026, 11, 10, 0, 0) + min * 60_000;

describe('neon wakes', () => {
  it('merges runs whose gap is within the idle window, in any input order', () => {
    expect(countWakes([{ start: m(10), end: m(12) }, { start: m(0), end: m(3) }, { start: m(7), end: m(9) }])).toBe(1);
    expect(countWakes([{ start: m(0), end: m(3) }, { start: m(9), end: m(10) }])).toBe(2);
    expect(countWakes([{ start: m(0), end: m(30) }, { start: m(5), end: m(6) }])).toBe(1); // contained
    expect(countWakes([])).toBe(0);
  });
  it('buckets wakes by the UTC day they started', () => {
    expect(wakesByDay([{ start: m(0), end: m(1) }, { start: m(24 * 60 + 5), end: m(24 * 60 + 6) }])).toEqual({ '2026-12-10': 1, '2026-12-11': 1 });
  });
});
