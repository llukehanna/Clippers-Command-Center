import { describe, it, expect } from 'vitest';
import { groupStories, pickTopStories, sameStory } from './cluster';
import { isPicksTitle } from './picks';
import type { MediaItem } from '../ui/types';
import dec13 from './__fixtures__/articles-2026-12-13.json';

const NOW = new Date('2026-12-13T19:10:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
let seq = 0;
const art = (p: Partial<MediaItem>): MediaItem => ({
  media_id: `m${seq++}`, kind: 'article', source: 'Yahoo Sports', url: 'https://x', title: 't', author: null,
  published_at: hoursAgo(1), engagement: null, comments: null, thumbnail_url: null, embed_url: null, feed_rank: null, ...p,
});

// The real /api/media article feed at 19:10 UTC on Dec 13, 2026 (Clippers at Spurs that night).
const feed = (dec13 as Array<Pick<MediaItem, 'source' | 'title' | 'published_at'>>)
  .map((r) => art(r))
  .filter((a) => !isPicksTitle(a.title));
const groups = groupStories(feed);
const groupWith = (needle: string) => groups.find((g) => g.items.some((i) => i.title.includes(needle)))!;

describe('groupStories on the Dec 13 feed', () => {
  it('turns 54 non-picks articles into 38 entries', () => {
    expect(feed).toHaveLength(54);
    expect(groups).toHaveLength(38);
    expect(groups.reduce((n, g) => n + g.items.length, 0)).toBe(54);
  });

  it('collects all 14 Tobias Harris debut stories, 12 outlets, under the newest ESPN headline', () => {
    const g = groupWith('Tobias Harris');
    expect(g.items).toHaveLength(14);
    expect(g.outlets).toHaveLength(12);
    expect(g.outlets[0]).toBe('ESPN');
    expect(g.lead.source).toBe('ESPN');
    expect(g.lead.title).toBe('Sources: Veteran F Harris set to make season debut Sunday for depleted Spurs');
    expect(g.latest).toBe('2026-12-13T14:19:15.000Z');
  });

  it('groups the Max Strus / Taylor Swift story and the Lakers three-team trade idea', () => {
    expect(groupWith('Max Strus').items).toHaveLength(3);
    expect(groupWith('Tristan da Silva').items).toHaveLength(2);
  });

  it('keeps distinct stories apart', () => {
    for (const t of [
      'Victor Wembanyama Lands on Injury Report After NBA Cup Final Loss',
      'San Antonio Spurs Injury Report vs. LA Clippers (Dec. 13)',
      'Clippers’ Reported Asking Price for Brook Lopez, Kris Dunn Revealed',
      'Clippers vs Spurs Preview: An Uphill Battle Against Wemby',
      // Same player, different stories.
      "Victor Wembanyama breaks SGA's NBA Cup scoring record despite final heartbreak",
      'Rockets Star Kevin Durant Links Up With UFC Legend Nate Diaz',
      'Rockets Star Kevin Durant Shouts Out Two Young Clippers After LA Loss',
    ])
      expect(groupWith(t).items, t).toHaveLength(1);
  });

  it('orders groups newest-first and items within a group newest-first', () => {
    const latest = groups.map((g) => g.latest);
    expect([...latest].sort().reverse()).toEqual(latest);
    for (const g of groups) {
      expect(g.items[0].published_at).toBe(g.latest);
      const ts = g.items.map((i) => i.published_at);
      expect([...ts].sort().reverse()).toEqual(ts);
    }
  });
});

describe('sameStory', () => {
  it('never merges headlines more than 48 hours apart', () => {
    const a = art({ title: 'Tobias Harris expected to make Spurs debut Sunday', published_at: hoursAgo(1) });
    const b = art({ title: 'Tobias Harris expected to make Spurs debut Sunday', published_at: hoursAgo(50) });
    expect(sameStory(a, b)).toBe(false);
  });
  it('never merges headlines with no meaningful words', () => {
    expect(sameStory(art({ title: 'Clippers vs. Spurs' }), art({ title: 'Spurs vs. Clippers' }))).toBe(false);
  });
});

describe('lead headline', () => {
  it('prefers a priority outlet, then the newest headline from it', () => {
    const g = groupStories([
      art({ source: 'Yardbarker', title: 'Kawhi Leonard ruled out vs Spurs with knee soreness', published_at: hoursAgo(1) }),
      art({ source: 'LA Times', title: 'Kawhi Leonard ruled out against Spurs, knee soreness', published_at: hoursAgo(3) }),
      art({ source: 'LA Times', title: 'Kawhi Leonard ruled out vs. Spurs with knee soreness', published_at: hoursAgo(2) }),
    ]);
    expect(g).toHaveLength(1);
    expect(g[0].lead.title).toBe('Kawhi Leonard ruled out vs. Spurs with knee soreness');
    expect(g[0].outlets).toEqual(['LA Times', 'Yardbarker']);
  });
  it('uses the newest headline when no priority outlet covered it', () => {
    const g = groupStories([
      art({ source: 'Yardbarker', title: 'Kawhi Leonard ruled out vs Spurs with knee soreness', published_at: hoursAgo(4) }),
      art({ source: 'Fadeaway World', title: 'Kawhi Leonard ruled out vs. Spurs, knee soreness', published_at: hoursAgo(2) }),
    ]);
    expect(g[0].lead.source).toBe('Fadeaway World');
  });
});

describe('pickTopStories', () => {
  it('on Dec 13 picks only the Harris story (Strus has 3 outlets but is 38h old)', () => {
    const top = pickTopStories(groups, NOW);
    expect(top.map((g) => g.lead.source)).toEqual(['ESPN']);
  });
  it('needs 3+ outlets, ranks by outlets and freshness, and caps at 3', () => {
    const story = (name: string, outlets: number, hours: number) =>
      Array.from({ length: outlets }, (_, i) =>
        art({ source: `Outlet ${i}`, title: `${name} agrees to contract extension with Clippers`, published_at: hoursAgo(hours) }),
      );
    const gs = groupStories([
      ...story('Ivica Zubac', 3, 5),
      ...story('Norman Powell', 6, 20),
      ...story('Derrick Jones', 4, 1),
      ...story('Bogdan Bogdanovic', 5, 3),
      ...story('Kobe Sanders', 2, 1),
    ]);
    const top = pickTopStories(gs, NOW);
    expect(top).toHaveLength(3);
    expect(top.map((g) => g.lead.title.split(' agrees')[0])).toEqual(['Bogdan Bogdanovic', 'Derrick Jones', 'Norman Powell']);
  });
});
