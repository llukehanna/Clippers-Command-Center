import { describe, it, expect, afterEach, vi } from 'vitest';
import { authorFeedToItems, authorFeedUrl, blueskyToItems, BSKY_AUTHORS, fetchAuthorFeed, fetchBlueskyTop } from './bluesky';

const p = (over: Record<string, unknown>) => ({
  uri: 'at://did:plc:abc/app.bsky.feed.post/3kxyz',
  author: { handle: 'lawmurray.bsky.social', displayName: 'Law Murray' },
  record: { text: 'Clippers starting five tonight: ...', createdAt: '2026-10-20T01:00:00.000Z' },
  likeCount: 40, repostCount: 5, replyCount: 3, ...over,
});

describe('blueskyToItems', () => {
  it('maps posts with a web URL and engagement', () => {
    const [item] = blueskyToItems({ posts: [p({})] });
    expect(item).toMatchObject({
      kind: 'bluesky', source: 'Bluesky', author: 'Law Murray', title: 'Clippers starting five tonight: ...',
      url: 'https://bsky.app/profile/lawmurray.bsky.social/post/3kxyz', engagement: 45, comments: 3,
      dedupKey: 'bsky:at://did:plc:abc/app.bsky.feed.post/3kxyz', publishedAt: '2026-10-20T01:00:00.000Z',
    });
  });
  it('drops low-engagement posts and posts that do not mention the Clippers', () => {
    expect(blueskyToItems({ posts: [p({ likeCount: 3 }), p({ record: { text: 'Lakers news', createdAt: '2026-10-20T01:00:00.000Z' } })] })).toEqual([]);
  });
  it('returns nothing for an unexpected payload', () => {
    expect(blueskyToItems({})).toEqual([]);
  });
  it('keeps only basketball Clippers posts, not nail or hair clippers', () => {
    const t = (text: string, i: number) =>
      p({ uri: `at://did:plc:abc/app.bsky.feed.post/${i}`, record: { text, createdAt: '2026-10-20T01:00:00.000Z' } });
    const items = blueskyToItems({ posts: [
      t('I bought Japanese steel nail clippers and honestly why have I slummed it', 1),
      t('My client had a barber fetish. The sound of the clippers could make him melt', 2),
      t('Kawhi looked sharp in the Clippers scrimmage today', 3),
      t('Big night for the LA Clippers', 4),
      t('Clippers sign a two-way guard ahead of training camp #ClipperNation', 5),
      t('Clippers vs Nuggets tonight, tip-off at 7:30', 6),
    ] });
    expect(items.map((i) => i.dedupKey.split('/').pop())).toEqual(['3', '4', '5', '6']);
  });
});

describe('fetchBlueskyTop', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a session with the credentials, then searches with the bearer token', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url === 'https://bsky.social/xrpc/com.atproto.server.createSession') {
        expect(init?.method).toBe('POST');
        expect(JSON.parse(init?.body as string)).toEqual({ identifier: 'clippers.bsky.social', password: 'app-pass-123' });
        return new Response(JSON.stringify({ accessJwt: 'jwt-abc' }), { status: 200 });
      }
      if (url.startsWith('https://bsky.social/xrpc/app.bsky.feed.searchPosts')) {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer jwt-abc');
        expect(url).toContain('q=clippers');
        return new Response(JSON.stringify({ posts: [] }), { status: 200 });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchBlueskyTop({ handle: 'clippers.bsky.social', appPassword: 'app-pass-123' }, new Date('2026-10-21T00:00:00.000Z'));

    expect(result).toEqual({ posts: [] });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('throws when the session request is not OK', async () => {
    const fetchMock = vi.fn(async () => new Response('nope', { status: 401 }));
    vi.stubGlobal('fetch', fetchMock);

    const err = await fetchBlueskyTop({ handle: 'clippers.bsky.social', appPassword: 'bad-secret' }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('bluesky session HTTP 401 — check BSKY_HANDLE / BSKY_APP_PASSWORD');
    expect((err as Error).message).not.toContain('clippers.bsky.social');
    expect((err as Error).message).not.toContain('bad-secret');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('author feeds', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const law = BSKY_AUTHORS.find((a) => a.handle === 'lawmurraythenu.bsky.social')!;
  const entry = (over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    post: { uri: 'at://did:plc:paf4vetn26bu7uggsie3vyrc/app.bsky.feed.post/3abc',
      author: { did: law.did, handle: law.handle, displayName: 'Law Murray 📘' },
      record: { text: 'Clippers starting five tonight', createdAt: '2026-12-11T01:00:00.000Z' }, likeCount: 2, repostCount: 1, replyCount: 0, ...over },
    ...extra,
  });
  const yes = () => true;

  it('pins the four accounts by DID, never lawmurray.bsky.social, and credits the Shams mirror', () => {
    expect(BSKY_AUTHORS.map((a) => a.handle)).toEqual(['lawmurraythenu.bsky.social', 'tomerazarly.bsky.social', 'notoriousohm.bsky.social', 'shamsbot.bsky.social']);
    for (const a of BSKY_AUTHORS) expect(a.did).toMatch(/^did:plc:[a-z0-9]{24}$/);
    expect(BSKY_AUTHORS.find((a) => a.handle === 'shamsbot.bsky.social')?.name).toBe('Shams Charania (via mirror)');
  });
  it('maps relevant original posts with the configured author and no likes floor', () => {
    expect(authorFeedToItems({ feed: [entry()] }, law, yes)[0]).toMatchObject({
      kind: 'bluesky', source: 'Bluesky', author: 'Law Murray', engagement: 3, priority: 1,
      url: `https://bsky.app/profile/${law.did}/post/3abc`, dedupKey: 'bsky:at://did:plc:paf4vetn26bu7uggsie3vyrc/app.bsky.feed.post/3abc',
    });
  });
  it('builds author-feed URLs from the pinned DID even when the response handle differs', () => {
    const e = entry({ author: { did: law.did, handle: 'renamed.example.com' } });
    expect(authorFeedToItems({ feed: [e] }, law, yes)[0].url).toBe(`https://bsky.app/profile/${law.did}/post/3abc`);
  });
  it('drops reposts, posts by another DID (renamed or squatted handle), irrelevant posts and junk', () => {
    expect(authorFeedToItems({ feed: [entry({}, { reason: { $type: 'app.bsky.feed.defs#reasonRepost' } })] }, law, yes)).toEqual([]);
    expect(authorFeedToItems({ feed: [entry({ author: { did: 'did:plc:someoneelse0000000000000', handle: law.handle } })] }, law, yes)).toEqual([]);
    expect(authorFeedToItems({ feed: [entry()] }, law, () => false)).toEqual([]);
    expect(authorFeedToItems({ nope: 1 }, law, yes)).toEqual([]);
  });
  it('fetches the public author feed by DID without credentials', async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      expect(url).toBe(authorFeedUrl(law.did));
      expect(url).toContain('actor=did%3Aplc%3Apaf4vetn26bu7uggsie3vyrc');
      expect(url).toContain('filter=posts_no_replies');
      expect((init?.headers as Record<string, string>)?.Authorization).toBeUndefined();
      return new Response(JSON.stringify({ feed: [] }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    expect(await fetchAuthorFeed(law)).toEqual({ feed: [] });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 502 })));
    await expect(fetchAuthorFeed(law)).rejects.toThrow('bluesky author feed HTTP 502');
  });
});
