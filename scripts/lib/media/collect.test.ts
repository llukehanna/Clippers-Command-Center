import { describe, it, expect } from 'vitest';
import { collectSources } from './collect';

const item = (t: string) => ({ kind: 'article', source: 'X', url: `https://x/${t}`, dedupKey: t, title: t, author: null,
  publishedAt: '2026-12-11T00:00:00Z', engagement: null, comments: null, thumbnailUrl: null, embedUrl: null, priority: 1, feedRank: null }) as const;

describe('collectSources', () => {
  it('collects every source, isolates failures and reports skipped ones', async () => {
    const log: string[] = [];
    const { items, results } = await collectSources([
      { source: 'A', run: async () => [item('a1'), item('a2')] },
      { source: 'B', run: async () => { throw new Error('HTTP 403'); } },
      { source: 'C', run: async () => [] },
    ], ['Bluesky search'], (m) => log.push(m));
    expect(items.map((i) => i.title)).toEqual(['a1', 'a2']);
    expect(results).toEqual([
      { source: 'A', status: 'ok', count: 2, error: null }, { source: 'B', status: 'error', count: 0, error: 'HTTP 403' },
      { source: 'C', status: 'ok', count: 0, error: null }, { source: 'Bluesky search', status: 'skipped', count: 0, error: null },
    ]);
    expect(log).toEqual(['A: 2 item(s)', 'B: FAILED (HTTP 403)', 'C: 0 item(s)', 'Bluesky search: skipped']);
  });
});
