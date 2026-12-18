import { describe, expect, it } from 'vitest';
import { cachedRoster, canSkipWrite, mediaHash, MEDIA_FORCE_WRITE_MS, MEDIA_ROSTER_MAX_AGE_MS, parseRunState, type MediaRunState } from './run-state';
import type { MediaItemInput } from './types';

const item = (over: Partial<MediaItemInput> = {}): MediaItemInput => ({
  kind: 'article', source: 'ESPN', url: 'https://espn.com/a', dedupKey: 'article:a', title: 'A', author: null,
  publishedAt: '2026-12-17T10:00:00.000Z', engagement: null, comments: null, thumbnailUrl: null, embedUrl: null,
  priority: 1, feedRank: null, ...over,
});

const now = new Date('2026-12-17T12:00:00Z');
const state = (over: Partial<MediaRunState> = {}): MediaRunState => ({
  hash: mediaHash([item()]), writtenAt: '2026-12-17T11:00:00Z', roster: ['Kris Dunn'], rosterAt: '2026-12-17T11:00:00Z', ...over,
});

describe('mediaHash', () => {
  it('ignores order, engagement, comments and Reddit ranks', () => {
    const a = item();
    const b = item({ dedupKey: 'reddit:1', kind: 'reddit', source: 'r/LAClippers', url: 'https://reddit.com/1', engagement: 5, feedRank: 1 });
    expect(mediaHash([a, b])).toBe(mediaHash([{ ...b, engagement: 90, comments: 4, feedRank: 3 }, a]));
  });

  it('changes with a new item or an edited one', () => {
    const h = mediaHash([item()]);
    expect(mediaHash([item(), item({ dedupKey: 'article:b', title: 'B' })])).not.toBe(h);
    expect(mediaHash([item({ title: 'A, updated' })])).not.toBe(h);
    expect(mediaHash([item({ thumbnailUrl: 'https://img/x.jpg' })])).not.toBe(h);
  });
});

describe('canSkipWrite', () => {
  it('skips only for the same items written less than the force-write interval ago', () => {
    const h = mediaHash([item()]);
    expect(canSkipWrite(state(), h, now)).toBe(true);
    expect(canSkipWrite(state(), 'other', now)).toBe(false);
    expect(canSkipWrite(null, h, now)).toBe(false);
    const old = new Date(now.getTime() - MEDIA_FORCE_WRITE_MS).toISOString();
    expect(canSkipWrite(state({ writtenAt: old }), h, now)).toBe(false);
    expect(canSkipWrite(state({ writtenAt: '2026-12-17T13:00:00Z' }), h, now)).toBe(false); // clock skew: write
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
  it('reads a stored state and rejects anything malformed', () => {
    expect(parseRunState(JSON.stringify(state()))).toEqual(state());
    expect(parseRunState(null)).toBeNull();
    expect(parseRunState('not json')).toBeNull();
    expect(parseRunState(JSON.stringify({ ...state(), roster: [1] }))).toBeNull();
    expect(parseRunState(JSON.stringify({ ...state(), writtenAt: 'soon' }))).toBeNull();
  });
});
