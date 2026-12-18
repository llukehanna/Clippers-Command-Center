import { describe, expect, it } from 'vitest';
import {
  cachedRoster, canSkipWrite, itemHashes, MEDIA_FORCE_WRITE_MS, MEDIA_ROSTER_MAX_AGE_MS, MEDIA_STATE_MAX_ROWS,
  nextRows, parseRunState, type MediaRunState,
} from './run-state';
import type { MediaItemInput } from './types';

const item = (over: Partial<MediaItemInput> = {}): MediaItemInput => ({
  kind: 'article', source: 'ESPN', url: 'https://espn.com/a', dedupKey: 'article:a', title: 'A', author: null,
  publishedAt: '2026-12-17T10:00:00.000Z', engagement: null, comments: null, thumbnailUrl: null, embedUrl: null,
  priority: 1, feedRank: null, ...over,
});
const b = item({ dedupKey: 'reddit:1', kind: 'reddit', source: 'r/LAClippers', url: 'https://reddit.com/1', engagement: 5, feedRank: 1 });

const now = new Date('2026-12-17T12:00:00Z');
const state = (over: Partial<MediaRunState> = {}): MediaRunState => ({
  rows: itemHashes([item(), b]), writtenAt: '2026-12-17T11:00:00Z', roster: ['Kris Dunn'], rosterAt: '2026-12-17T11:00:00Z', ...over,
});

describe('itemHashes', () => {
  it('ignores engagement, comments and Reddit ranks', () => {
    expect(itemHashes([{ ...b, engagement: 90, comments: 4, feedRank: 3 }])).toEqual(itemHashes([b]));
  });

  it('changes with an edited item', () => {
    const [h] = itemHashes([item()]);
    expect(itemHashes([item({ title: 'A, updated' })])[0]).not.toBe(h);
    expect(itemHashes([item({ thumbnailUrl: 'https://img/x.jpg' })])[0]).not.toBe(h);
  });
});

describe('canSkipWrite', () => {
  it('skips when every fetched item was stored by a write under the force-write interval ago', () => {
    expect(canSkipWrite(state(), itemHashes([b, item()]), now)).toBe(true);
    expect(canSkipWrite(state(), itemHashes([item()]), now)).toBe(true); // b dropped out of its feed
    expect(canSkipWrite(state(), itemHashes([item(), item({ dedupKey: 'article:c', title: 'C' })]), now)).toBe(false);
    expect(canSkipWrite(state(), itemHashes([item({ title: 'A, updated' })]), now)).toBe(false);
    expect(canSkipWrite(null, itemHashes([item()]), now)).toBe(false);
    const old = new Date(now.getTime() - MEDIA_FORCE_WRITE_MS).toISOString();
    expect(canSkipWrite(state({ writtenAt: old }), itemHashes([item()]), now)).toBe(false);
    expect(canSkipWrite(state({ writtenAt: '2026-12-17T13:00:00Z' }), itemHashes([item()]), now)).toBe(false); // clock skew: write
  });
});

describe('nextRows', () => {
  it('keeps this run first, then earlier writes, without repeats, capped', () => {
    expect(nextRows(state({ rows: ['x', 'y'] }), ['y', 'z'])).toEqual(['y', 'z', 'x']);
    expect(nextRows(null, ['a'])).toEqual(['a']);
    const many = Array.from({ length: MEDIA_STATE_MAX_ROWS + 5 }, (_, i) => `r${i}`);
    expect(nextRows(state({ rows: many }), ['new'])).toHaveLength(MEDIA_STATE_MAX_ROWS);
  });
});

describe('cachedRoster', () => {
  it('reuses recent names (an empty roster too), not stale ones', () => {
    expect(cachedRoster(state(), now)).toEqual(['Kris Dunn']);
    expect(cachedRoster(state({ roster: [] }), now)).toEqual([]);
    const old = new Date(now.getTime() - MEDIA_ROSTER_MAX_AGE_MS).toISOString();
    expect(cachedRoster(state({ rosterAt: old }), now)).toBeNull();
    expect(cachedRoster(null, now)).toBeNull();
  });
});

describe('parseRunState', () => {
  it('reads a stored state and rejects anything malformed, or the old single-hash shape', () => {
    expect(parseRunState(JSON.stringify(state()))).toEqual(state());
    expect(parseRunState(null)).toBeNull();
    expect(parseRunState('not json')).toBeNull();
    expect(parseRunState(JSON.stringify({ ...state(), roster: [1] }))).toBeNull();
    expect(parseRunState(JSON.stringify({ ...state(), writtenAt: 'soon' }))).toBeNull();
    const legacy: Record<string, unknown> = { ...state(), hash: 'abc' };
    delete legacy.rows;
    expect(parseRunState(JSON.stringify(legacy))).toBeNull();
  });
});
