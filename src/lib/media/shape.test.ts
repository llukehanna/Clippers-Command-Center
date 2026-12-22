import { describe, it, expect } from 'vitest';
import { shapeMedia, socialScore } from './shape';
import type { MediaItem } from '../ui/types';

const now = new Date('2026-10-20T12:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3_600_000).toISOString();
const item = (p: Partial<MediaItem>): MediaItem => ({
  media_id: Math.random().toString(36), kind: 'article', source: 'ESPN', url: 'https://x', title: 't', author: null,
  published_at: hoursAgo(1), engagement: null, comments: null, thumbnail_url: null, embed_url: null, feed_rank: null, ...p,
});

describe('socialScore', () => {
  it('decays engagement with age', () => {
    expect(socialScore({ engagement: 100, published_at: hoursAgo(0) }, now)).toBeCloseTo(100 / 2 ** 1.5);
    expect(socialScore({ engagement: 100, published_at: hoursAgo(10) }, now)).toBeLessThan(socialScore({ engagement: 100, published_at: hoursAgo(1) }, now));
    expect(socialScore({ engagement: null, published_at: hoursAgo(1) }, now)).toBe(0);
  });
});

describe('shapeMedia', () => {
  it('splits articles (newest first) from social (hottest first) and applies the limit', () => {
    const rows = [
      item({ media_id: 'a-old', published_at: hoursAgo(5) }),
      item({ media_id: 'a-new', published_at: hoursAgo(1) }),
      item({ media_id: 's-fresh', kind: 'tweet', engagement: 300, published_at: hoursAgo(1) }),
      item({ media_id: 's-big-old', kind: 'reddit', engagement: 900, published_at: hoursAgo(30) }),
      item({ media_id: 's-small', kind: 'bluesky', engagement: 20, published_at: hoursAgo(1) }),
    ];
    const out = shapeMedia(rows, now, 2);
    expect(out.articles.map((i) => i.media_id)).toEqual(['a-new', 'a-old']);
    expect(out.social.map((i) => i.media_id)).toEqual(['s-fresh', 's-big-old']);
  });

  it('orders Reddit by feed_rank ascending then unranked-by-recency, others by heat, and interleaves starting with Reddit', () => {
    const rows = [
      item({ media_id: 'r-rank2', kind: 'reddit', source: 'r/LAClippers', feed_rank: 2, published_at: hoursAgo(3) }),
      item({ media_id: 'r-rank1', kind: 'reddit', source: 'r/LAClippers', feed_rank: 1, published_at: hoursAgo(4) }),
      item({ media_id: 'r-unranked-new', kind: 'reddit', source: 'r/LAClippers', feed_rank: null, published_at: hoursAgo(0.5) }),
      item({ media_id: 'r-unranked-old', kind: 'reddit', source: 'r/LAClippers', feed_rank: null, published_at: hoursAgo(2) }),
      item({ media_id: 'b-hot', kind: 'bluesky', source: 'Bluesky', engagement: 300, published_at: hoursAgo(1) }),
      item({ media_id: 'b-cold', kind: 'bluesky', source: 'Bluesky', engagement: 900, published_at: hoursAgo(30) }),
    ];
    const out = shapeMedia(rows, now, 10);
    expect(out.social.map((i) => i.media_id)).toEqual([
      'r-rank1', 'b-hot', 'r-rank2', 'b-cold', 'r-unranked-new', 'r-unranked-old',
    ]);
  });

  it('a lone Reddit source still returns its own rank-then-recency order', () => {
    const rows = [
      item({ media_id: 'r-rank2', kind: 'reddit', source: 'r/LAClippers', feed_rank: 2, published_at: hoursAgo(3) }),
      item({ media_id: 'r-rank1', kind: 'reddit', source: 'r/LAClippers', feed_rank: 1, published_at: hoursAgo(4) }),
      item({ media_id: 'r-unranked-new', kind: 'reddit', source: 'r/LAClippers', feed_rank: null, published_at: hoursAgo(0.5) }),
      item({ media_id: 'r-unranked-old', kind: 'reddit', source: 'r/LAClippers', feed_rank: null, published_at: hoursAgo(2) }),
    ];
    const out = shapeMedia(rows, now, 10);
    expect(out.social.map((i) => i.media_id)).toEqual(['r-rank1', 'r-rank2', 'r-unranked-new', 'r-unranked-old']);
  });

  it('a lone non-Reddit source still returns its own heat order', () => {
    const rows = [
      item({ media_id: 'b-hot', kind: 'bluesky', source: 'Bluesky', engagement: 300, published_at: hoursAgo(1) }),
      item({ media_id: 'b-cold', kind: 'bluesky', source: 'Bluesky', engagement: 900, published_at: hoursAgo(30) }),
    ];
    const out = shapeMedia(rows, now, 10);
    expect(out.social.map((i) => i.media_id)).toEqual(['b-hot', 'b-cold']);
  });

  it('leads with X (tweet) items, ranked by feed_rank ascending (null last) then published_at desc, ahead of the Reddit/other interleave', () => {
    const rows = [
      item({ media_id: 'x-rank2', kind: 'tweet', source: 'r/LAClippers', feed_rank: 2, published_at: hoursAgo(5) }),
      item({ media_id: 'x-rank1', kind: 'tweet', source: 'r/LAClippers', feed_rank: 1, published_at: hoursAgo(6) }),
      item({ media_id: 'x-unranked-new', kind: 'tweet', source: 'r/LAClippers', feed_rank: null, published_at: hoursAgo(0.5) }),
      item({ media_id: 'x-unranked-old', kind: 'tweet', source: 'r/LAClippers', feed_rank: null, published_at: hoursAgo(2) }),
      item({ media_id: 'r-rank1', kind: 'reddit', source: 'r/LAClippers', feed_rank: 1, published_at: hoursAgo(4) }),
      item({ media_id: 'b-hot', kind: 'bluesky', source: 'Bluesky', engagement: 300, published_at: hoursAgo(1) }),
    ];
    const out = shapeMedia(rows, now, 10);
    expect(out.social.map((i) => i.media_id)).toEqual([
      'x-rank1', 'x-rank2', 'x-unranked-new', 'x-unranked-old', 'r-rank1', 'b-hot',
    ]);
  });

  it('applies the limit across the whole list, X items first', () => {
    const rows = [
      item({ media_id: 'x1', kind: 'tweet', source: 'r/LAClippers', feed_rank: 1, published_at: hoursAgo(4) }),
      item({ media_id: 'x2', kind: 'tweet', source: 'r/LAClippers', feed_rank: 2, published_at: hoursAgo(3) }),
      item({ media_id: 'r-rank1', kind: 'reddit', source: 'r/LAClippers', feed_rank: 1, published_at: hoursAgo(4) }),
      item({ media_id: 'b-hot', kind: 'bluesky', source: 'Bluesky', engagement: 300, published_at: hoursAgo(1) }),
    ];
    const out = shapeMedia(rows, now, 3);
    expect(out.social.map((i) => i.media_id)).toEqual(['x1', 'x2', 'r-rank1']);
  });

  it('applies the limit across the interleaved list', () => {
    const rows = [
      item({ media_id: 'r-rank1', kind: 'reddit', source: 'r/LAClippers', feed_rank: 1, published_at: hoursAgo(4) }),
      item({ media_id: 'r-rank2', kind: 'reddit', source: 'r/LAClippers', feed_rank: 2, published_at: hoursAgo(3) }),
      item({ media_id: 'b-hot', kind: 'bluesky', source: 'Bluesky', engagement: 300, published_at: hoursAgo(1) }),
      item({ media_id: 'b-cold', kind: 'bluesky', source: 'Bluesky', engagement: 900, published_at: hoursAgo(30) }),
    ];
    const out = shapeMedia(rows, now, 3);
    expect(out.social.map((i) => i.media_id)).toEqual(['r-rank1', 'b-hot', 'r-rank2']);
  });

  it('groups same-story articles: one per story in articles, Top stories split out of latest, picks pages dropped', () => {
    const harris = (src: string, h: number) =>
      item({ media_id: `h-${src}`, source: src, title: 'Tobias Harris expected to make Spurs debut Sunday vs. Clippers', published_at: hoursAgo(h) });
    const rows = [
      harris('ESPN', 3),
      harris('Yahoo Sports', 2),
      harris('RealGM', 1),
      item({ media_id: 'preview', source: '213Hoops', title: 'Clippers vs Spurs Preview: An Uphill Battle Against Wemby', published_at: hoursAgo(4) }),
      item({ media_id: 'picks', source: 'PickDawgz', title: 'Clippers vs Spurs Prediction 12/13/2026 NBA Picks Today', published_at: hoursAgo(0.5) }),
    ];
    const out = shapeMedia(rows, now, 10);
    expect(out.articles.map((i) => i.media_id)).toEqual(['h-RealGM', 'preview']);
    expect(out.top).toHaveLength(1);
    expect(out.top[0].lead.media_id).toBe('h-ESPN');
    expect(out.top[0].outlets).toEqual(['ESPN', 'Yahoo Sports', 'RealGM']);
    expect(out.latest.map((g) => g.lead.media_id)).toEqual(['preview']);
  });

  it('drops already stored betting pages at read time, whatever shape the matchup takes', () => {
    const rows = [
      item({ media_id: 'dk', source: 'DraftKings Network', title: 'Denver Nuggets at LA Clippers prediction, pick for Monday 12/21/26' }),
      item({ media_id: 'b365', source: 'bet365', title: 'Nuggets vs. Clippers: Preview, Props & Betting Odds' }),
      item({ media_id: 'fd', source: 'FanDuel Sportsbook', title: 'Indiana Pacers @ Los Angeles Clippers Odds' }),
      item({ media_id: 'trade', source: 'ESPN', title: 'Clippers trade first-round pick' }),
    ];
    const out = shapeMedia(rows, now, 10);
    expect(out.articles.map((i) => i.media_id)).toEqual(['trade']);
    expect([...out.top, ...out.latest].map((g) => g.lead.media_id)).toEqual(['trade']);
  });

  it('applies the limit to latest stories', () => {
    const rows = [1, 2, 3].map((h) => item({ media_id: `a${h}`, title: `Headline number ${h} about Zubac rebounding record ${h}`, published_at: hoursAgo(h * 60) }));
    expect(shapeMedia(rows, now, 2).latest.map((g) => g.lead.media_id)).toEqual(['a1', 'a2']);
  });
});
