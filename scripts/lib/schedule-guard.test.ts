import { describe, it, expect } from 'vitest';
import { decideSkip, type GuardRun } from './schedule-guard';

const now = Date.parse('2026-12-12T13:00:00Z');
const run = (id: number, created: string, status = 'completed', conclusion: string | null = 'success'): GuardRun => ({
  id,
  status,
  conclusion,
  created_at: created,
});

describe('decideSkip', () => {
  it('skips when another run succeeded inside the window', () => {
    expect(decideSkip([run(2, '2026-12-12T10:00:30Z')], 1, now, 5)).toBe(true);
  });
  it('skips when another run is still queued or in progress', () => {
    expect(decideSkip([run(2, '2026-12-12T12:59:00Z', 'in_progress', null)], 1, now, 5)).toBe(true);
    expect(decideSkip([run(2, '2026-12-12T12:59:00Z', 'queued', null)], 1, now, 5)).toBe(true);
  });
  it('runs when the only recent run failed, is outside the window, or is itself', () => {
    expect(decideSkip([run(2, '2026-12-12T12:00:00Z', 'completed', 'failure')], 1, now, 5)).toBe(false);
    expect(decideSkip([run(2, '2026-12-12T07:59:59Z')], 1, now, 5)).toBe(false);
    expect(decideSkip([run(1, '2026-12-12T12:59:00Z', 'in_progress', null)], 1, now, 5)).toBe(false);
  });
  it('fails open when the API could not be read', () => {
    expect(decideSkip(null, 1, now, 5)).toBe(false);
  });
});
