// scripts/lib/media/bluesky.ts
// Bluesky sources. (1) Top posts mentioning the Clippers in the last 24 hours,
// via authenticated search (a free app password) — the public AppView blocks
// unauthenticated app.bsky.feed.searchPosts with a 403; skipped by sync-media
// when BSKY_HANDLE / BSKY_APP_PASSWORD are unset. (2) Reporter author feeds,
// fetched unauthenticated from the public AppView by DID (handles can be
// renamed or squatted); only original posts by that DID are kept.
import type { MediaItemInput } from './types.js';

export const BSKY_MIN_LIKES = 10;
const MENTION = /\bclippers\b/i;
// "clippers" alone mostly finds nail and hair clippers; a post must also carry
// a basketball cue to count as Clippers news.
const BASKETBALL = new RegExp(
  [
    'nba', 'basketball', 'hoops', 'l\\.?\\s?a\\.? clippers', 'los angeles clippers', '#?clipper ?nation', '#clippers',
    'kawhi', 'leonard', 'harden', 'zubac', 'ballmer', 'intuit dome', 'ty lue', 'coach lue', 'lob city',
    'lakers', 'warriors', 'nuggets', 'suns', 'kings', 'mavs', 'mavericks', 'thunder', 'rockets', 'spurs',
    'playoffs?', 'play-in', 'preseason', 'training camp', 'scrimmage', 'starting (five|lineup)', 'tip-?off',
    'trade[ds]?', 'roster', 'two-way', 'draft', 'free agen(t|cy)', 'rebounds?', 'assists?', 'three-pointers?',
  ].map((w) => `\\b${w}\\b`).join('|'),
  'i'
);

export interface BlueskyCredentials { handle: string; appPassword: string }

interface BskyPost {
  uri: string;
  author: { did?: string; handle: string; displayName?: string };
  record: { text?: string; createdAt?: string };
  likeCount?: number; repostCount?: number; replyCount?: number;
}

function postToItem(p: BskyPost, authorName: string, text: string, created: Date, profile: string = p.author.handle): MediaItemInput {
  const rkey = p.uri.split('/').pop();
  return {
    kind: 'bluesky', source: 'Bluesky',
    url: `https://bsky.app/profile/${profile}/post/${rkey}`,
    dedupKey: `bsky:${p.uri}`,
    title: text.length > 300 ? `${text.slice(0, 297)}…` : text,
    author: authorName,
    publishedAt: created.toISOString(),
    engagement: (p.likeCount ?? 0) + (p.repostCount ?? 0),
    comments: p.replyCount ?? null,
    thumbnailUrl: null, embedUrl: null, priority: 1, feedRank: null,
  };
}

export function blueskyToItems(resp: unknown): MediaItemInput[] {
  const posts = (resp as { posts?: BskyPost[] })?.posts;
  if (!Array.isArray(posts)) return [];
  const items: MediaItemInput[] = [];
  for (const p of posts) {
    const text = (p.record?.text ?? '').trim();
    const created = new Date(p.record?.createdAt ?? '');
    if (!text || !MENTION.test(text) || !BASKETBALL.test(text) || Number.isNaN(created.getTime())) continue;
    if ((p.likeCount ?? 0) < BSKY_MIN_LIKES) continue;
    items.push(postToItem(p, p.author.displayName || p.author.handle, text, created));
  }
  return items;
}

export interface BlueskyAuthor { did: string; handle: string; name: string }

/** Pinned by DID (resolved via app.bsky.actor.getProfile); the handle only builds post URLs. */
export const BSKY_AUTHORS: readonly BlueskyAuthor[] = [
  { did: 'did:plc:paf4vetn26bu7uggsie3vyrc', handle: 'lawmurraythenu.bsky.social', name: 'Law Murray' },
  { did: 'did:plc:ukmnw6egw2cczaqeasvd4iln', handle: 'tomerazarly.bsky.social', name: 'Tomer Azarly' },
  { did: 'did:plc:7k62at5voxjohqent4jhzqkw', handle: 'notoriousohm.bsky.social', name: 'Ohm Youngmisuk' },
  { did: 'did:plc:sa73fbx3vxzh2fw5pu5wmief', handle: 'shamsbot.bsky.social', name: 'Shams Charania (via mirror)' },
];

export function authorFeedUrl(did: string): string {
  return `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?actor=${encodeURIComponent(did)}&filter=posts_no_replies&limit=50`;
}

export async function fetchAuthorFeed(author: BlueskyAuthor): Promise<unknown> {
  const res = await fetch(authorFeedUrl(author.did), {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`bluesky author feed HTTP ${res.status}`);
  return res.json();
}

export function authorFeedToItems(resp: unknown, author: BlueskyAuthor, isRelevant: (text: string) => boolean): MediaItemInput[] {
  const feed = (resp as { feed?: { post?: BskyPost; reason?: unknown }[] })?.feed;
  if (!Array.isArray(feed)) return [];
  const items: MediaItemInput[] = [];
  for (const entry of feed) {
    const p = entry?.post;
    if (!p || entry.reason || p.author?.did !== author.did || typeof p.uri !== 'string') continue;
    const text = (p.record?.text ?? '').trim();
    const created = new Date(p.record?.createdAt ?? '');
    if (!text || Number.isNaN(created.getTime()) || !isRelevant(text)) continue;
    items.push(postToItem(p, author.name, text, created, author.did));
  }
  return items;
}

export async function fetchBlueskyTop(creds: BlueskyCredentials, now: Date = new Date()): Promise<unknown> {
  const sessionRes = await fetch('https://bsky.social/xrpc/com.atproto.server.createSession', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: creds.handle, password: creds.appPassword }),
    signal: AbortSignal.timeout(15_000),
  });
  // Never include the credentials themselves in the message.
  if (!sessionRes.ok) throw new Error(`bluesky session HTTP ${sessionRes.status} — check BSKY_HANDLE / BSKY_APP_PASSWORD`);
  const { accessJwt } = (await sessionRes.json()) as { accessJwt?: string };
  if (!accessJwt) throw new Error('bluesky session missing token');

  const since = new Date(now.getTime() - 24 * 3_600_000).toISOString();
  const q = new URLSearchParams({ q: 'clippers', sort: 'top', since, limit: '50' });
  const res = await fetch(`https://bsky.social/xrpc/app.bsky.feed.searchPosts?${q}`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${accessJwt}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`bluesky search HTTP ${res.status}`);
  return res.json();
}
