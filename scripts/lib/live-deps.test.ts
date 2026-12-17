import { afterEach, describe, expect, it, vi } from 'vitest';
import summary from './__fixtures__/espn-summary-401909920.json';
import scoreboard from './__fixtures__/espn-scoreboard-20261102.json';
import { espnFeedsWith } from './live-deps';

// TOR @ LAC, 2026-11-02 (ESPN 401909920, NBA 0022600171), trimmed fixtures.
const NBA_ID = '22600171';
const context = async () => ({ homeTricode: 'LAC', awayTricode: 'TOR', gameDate: '2026-11-02', resolve: (id: string) => -Number(id) });

function stubEspn() {
  const bodies = { summary: JSON.stringify(summary), scoreboard: JSON.stringify(scoreboard) };
  const calls = { summary: 0, scoreboard: 0 };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const kind = String(url).includes('/summary') ? 'summary' : 'scoreboard';
    calls[kind]++;
    return new Response(bodies[kind], { status: 200 });
  }));
  return { bodies, calls };
}

afterEach(() => vi.unstubAllGlobals());

describe('espnFeedsWith prefetch', () => {
  it('takes a changed summary through fetch, parse, convert, one step per call', async () => {
    const espn = stubEspn();
    let t = 1_000_000;
    const feeds = espnFeedsWith(context, NBA_ID, () => t);
    expect(await feeds.prime()).toBe(true);
    expect(await feeds.prefetch()).toBe('fetched');
    expect(await feeds.prefetch()).toBe('parsing');
    expect(await feeds.prefetch()).toBe('parsed');
    expect(await feeds.prefetch()).toBe('ready');
    const fetched = espn.calls.summary;
    const pbp = await feeds.fetchPbp(NBA_ID);
    if (pbp.status !== 200) throw new Error('expected a body');
    expect(pbp.body.game.actions.length).toBeGreaterThan(0);
    expect(espn.calls.summary).toBe(fetched); // the tick reuses the prefetched summary
    t += 3_000;
    expect(await feeds.prefetch()).toBeNull(); // same bytes
    expect(await feeds.fetchPbp(NBA_ID)).toMatchObject({ body: pbp.body });
    expect(((await feeds.fetchPbp(NBA_ID)) as typeof pbp).body).toBe(pbp.body);
    espn.bodies.summary = JSON.stringify({ ...summary, plays: summary.plays.slice(0, -1) });
    t += 3_000;
    expect(await feeds.prefetch()).toBe('fetched');
  });

  it('fetches the scoreboard ahead of the poller asking for it', async () => {
    const espn = stubEspn();
    let t = 1_000_000;
    const feeds = espnFeedsWith(context, NBA_ID, () => t);
    await feeds.fetchScoreboard(); // the poller's ask, once a minute while live
    const asked = espn.calls.scoreboard;
    t += 30_000;
    while (await feeds.prefetch()); // not due yet: only the summary's steps
    expect(espn.calls.scoreboard).toBe(asked);
    t += 26_000;
    expect(await feeds.prefetch()).toBe('scoreboard');
    expect(espn.calls.scoreboard).toBe(asked + 1);
    t += 4_000;
    await feeds.fetchScoreboard(); // served from the copy fetched ahead
    expect(espn.calls.scoreboard).toBe(asked + 1);
    t += 15_000;
    await feeds.fetchScoreboard(); // nothing fresh ahead: fetches
    expect(espn.calls.scoreboard).toBe(asked + 2);
  });

  it('fetches the scoreboard ahead every tick while the poller asks every tick', async () => {
    const espn = stubEspn();
    let t = 1_000_000;
    const feeds = espnFeedsWith(context, NBA_ID, () => t);
    await feeds.fetchScoreboard();
    t += 10_000;
    await feeds.fetchScoreboard(); // tip watch: every 10 s
    t += 10_000;
    expect(await feeds.prefetch()).toBe('scoreboard');
    const n = espn.calls.scoreboard;
    await feeds.fetchScoreboard();
    expect(espn.calls.scoreboard).toBe(n);
  });
});
