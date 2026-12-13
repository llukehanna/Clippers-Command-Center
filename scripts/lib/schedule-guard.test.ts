import { describe, it, expect } from 'vitest';
import { decideSkip, type GuardRun } from './schedule-guard';

const now = Date.parse('2026-12-12T13:00:00Z');
const run = (id: number, created: string, status = 'completed', conclusion: string | null = 'success', event = 'workflow_dispatch'): GuardRun => ({
  event,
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
  it('ignores schedule runs, completed or active, so skips never chain', () => {
    expect(decideSkip([run(2, '2026-12-12T10:00:30Z', 'completed', 'success', 'schedule')], 1, now, 5)).toBe(false);
    expect(decideSkip([run(2, '2026-12-12T12:59:00Z', 'in_progress', null, 'schedule')], 1, now, 5)).toBe(false);
    expect(decideSkip([run(2, '2026-12-12T12:59:00Z', 'queued', null, 'schedule'), run(3, '2026-12-12T12:00:00Z', 'completed', 'success', 'schedule')], 1, now, 5)).toBe(false);
  });
  it('counts dispatched runs next to ignored schedule runs', () => {
    expect(decideSkip([run(3, '2026-12-12T12:00:00Z', 'completed', 'success', 'schedule'), run(2, '2026-12-12T12:30:00Z', 'in_progress', null, 'workflow_dispatch')], 1, now, 5)).toBe(true);
  });
  it('runs when a non-schedule run created after the newest covering run was cancelled (its changes would wait)', () => {
    const covering = run(2, '2026-12-12T12:00:00Z', 'in_progress', null);
    const cancelled = run(3, '2026-12-12T12:10:00Z', 'completed', 'cancelled', 'push');
    expect(decideSkip([cancelled, covering], 1, now, 5)).toBe(false);
    expect(decideSkip([run(3, '2026-12-12T12:10:00Z', 'completed', 'cancelled'), run(2, '2026-12-12T12:00:00Z')], 1, now, 5)).toBe(false);
  });
  it('still skips when the cancelled run came before the covering run', () => {
    expect(decideSkip([run(3, '2026-12-12T12:10:00Z'), run(2, '2026-12-12T12:00:00Z', 'completed', 'cancelled')], 1, now, 5)).toBe(true);
  });
  it('ignores cancelled schedule runs (a replaced fallback carries no changes)', () => {
    expect(decideSkip([run(3, '2026-12-12T12:10:00Z', 'completed', 'cancelled', 'schedule'), run(2, '2026-12-12T12:00:00Z')], 1, now, 5)).toBe(true);
  });
  it('fails open when the API could not be read', () => {
    expect(decideSkip(null, 1, now, 5)).toBe(false);
  });
});
