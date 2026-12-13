import { describe, it, expect } from 'vitest';
import { recordRun, staleSources, staleWarning } from './health';

const t0 = new Date('2026-12-01T15:07:00Z');
const at = (days: number) => new Date(t0.getTime() + days * 86_400_000);
const ok = (source: string, count: number) => ({ source, status: 'ok' as const, count, error: null });
const err = (source: string, error: string) => ({ source, status: 'error' as const, count: 0, error });

describe('source health', () => {
  it('records first sight, items and errors', () => {
    let h = recordRun({}, [ok('213Hoops', 10), err('RealGM', 'HTTP 403')], t0);
    expect(h['213Hoops']).toMatchObject({ firstSeenAt: t0.toISOString(), lastItemsAt: t0.toISOString(), lastStatus: 'ok', lastCount: 10 });
    expect(h.RealGM).toMatchObject({ lastStatus: 'error', lastError: 'HTTP 403', lastOkAt: null, lastItemsAt: null });
    h = recordRun(h, [err('213Hoops', 'timeout'), ok('RealGM', 0)], at(1));
    expect(h['213Hoops']).toMatchObject({ lastItemsAt: t0.toISOString(), lastError: 'timeout' });
    expect(h.RealGM).toMatchObject({ lastOkAt: at(1).toISOString(), lastItemsAt: null, lastError: null });
  });

  it('keeps skipped sources and drops sources no longer configured', () => {
    const h = recordRun({}, [ok('Bluesky search', 3), ok('Old feed', 1)], t0);
    const next = recordRun(h, [{ source: 'Bluesky search', status: 'skipped', count: 0, error: null }], at(1));
    expect(next).toEqual({ 'Bluesky search': h['Bluesky search'] });
  });

  it('warns after 7 days without items, not before', () => {
    const h = recordRun({}, [ok('213Hoops', 5), err('RealGM', 'HTTP 403')], t0);
    expect(staleSources(h, new Date(at(7).getTime() - 60_000))).toEqual([]);
    expect(staleSources(h, at(7))).toEqual([{ source: '213Hoops', days: 7, lastError: null }, { source: 'RealGM', days: 7, lastError: 'HTTP 403' }]);
  });

  it('does not warn for sources skipped this run', () => {
    const h = recordRun({}, [ok('Bluesky search', 1), ok('213Hoops', 1)], t0);
    const results = [{ source: 'Bluesky search', status: 'skipped' as const, count: 0, error: null }, ok('213Hoops', 0)];
    expect(staleSources(h, at(9), 7, results).map((s) => s.source)).toEqual(['213Hoops']);
    expect(staleSources(h, at(9)).map((s) => s.source)).toEqual(['Bluesky search', '213Hoops']);
  });

  it('formats a single-line GitHub warning', () => {
    expect(staleWarning({ source: 'RealGM', days: 8, lastError: 'HTTP 403\nblocked' }))
      .toBe('::warning title=Media source quiet::RealGM: no items for 8 days (last error: HTTP 403%0Ablocked)');
  });
});
