import { env } from 'cloudflare:workers';
import { createExecutionContext } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { dispatchWorkflow, finishedRecently, planWake, PRE_TIP_MS, shadowRoomKey } from '../src/live-poller';

const MIN = 60_000;
const call = (req: Request) => worker.fetch(req, env, createExecutionContext());

describe('planWake', () => {
  const tip = Date.parse('2026-12-17T00:00:00Z');
  const game = { tipMs: tip, isPreseason: false, shadow: false, pregameDone: false };

  it('refreshes pregame insights at tip − 75 min, then polls from tip − 10 min', () => {
    expect(planWake(game, tip - 5 * 60 * MIN)).toEqual({ at: tip - 75 * MIN, step: 'pregame' });
    expect(planWake(game, tip - 30 * MIN)).toEqual({ at: tip - 30 * MIN, step: 'pregame' });
    expect(planWake({ ...game, pregameDone: true }, tip - 30 * MIN)).toEqual({ at: tip - PRE_TIP_MS, step: 'poll' });
  });

  it('skips the pregame refresh for preseason, shadow runs and once polling is due', () => {
    expect(planWake({ ...game, isPreseason: true }, tip - 2 * 60 * MIN).step).toBe('poll');
    expect(planWake({ ...game, shadow: true }, tip - 2 * 60 * MIN).step).toBe('poll');
    expect(planWake(game, tip - 5 * MIN)).toEqual({ at: tip - 5 * MIN, step: 'poll' });
  });

  it('polls at once without a tip time or after tip', () => {
    expect(planWake({ ...game, tipMs: null }, tip)).toEqual({ at: tip, step: 'poll' });
    expect(planWake(game, tip + 60 * MIN)).toEqual({ at: tip + 60 * MIN, step: 'poll' });
  });
});

describe('finishedRecently', () => {
  const tip = Date.parse('2026-12-17T03:30:00Z');

  it('answers arm() without Neon while the finished game is still in the 4 h look-back', () => {
    const last = { gameDbId: '42', atMs: tip };
    expect(finishedRecently(last, tip + 3 * 60 * MIN)).toBe(true);
    expect(finishedRecently(last, tip + 4 * 60 * MIN)).toBe(true);
    expect(finishedRecently(last, tip + 4 * 60 * MIN + 1)).toBe(false);
    expect(finishedRecently(undefined, tip)).toBe(false);
  });
});

describe('dispatchWorkflow', () => {
  const repo = { GH_REPO: 'owner/repo' as const };

  it('reports a missing token without calling GitHub', async () => {
    let called = false;
    const r = await dispatchWorkflow(repo as never, 'post-game.yml', undefined, (async () => {
      called = true;
      return new Response(null, { status: 204 });
    }) as typeof fetch);
    expect(r.outcome).toBe('no-token');
    expect(called).toBe(false);
  });

  it('posts ref main (and inputs) and treats 204 as sent, anything else as failed', async () => {
    const seen: Array<{ url: string; body: unknown; auth: string | null }> = [];
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get('Authorization') });
      return new Response(null, { status: seen.length === 1 ? 204 : 401 });
    }) as unknown as typeof fetch;
    const e = { ...repo, GH_DISPATCH_TOKEN: 'tok' } as never;
    expect((await dispatchWorkflow(e, 'game-night.yml', { mode: 'pregame' }, fetchFn)).outcome).toBe('sent');
    expect((await dispatchWorkflow(e, 'post-game.yml', undefined, fetchFn)).outcome).toBe('failed');
    expect(seen[0]).toEqual({
      url: 'https://api.github.com/repos/owner/repo/actions/workflows/game-night.yml/dispatches',
      body: { ref: 'main', inputs: { mode: 'pregame' } },
      auth: 'Bearer tok',
    });
    expect(seen[1].body).toEqual({ ref: 'main' });
  });
});

describe('poller routes', () => {
  it('refuse a missing or wrong arm secret', async () => {
    expect((await call(new Request('https://hub/arm', { method: 'POST' }))).status).toBe(401);
    const wrong = { Authorization: 'Bearer nope' };
    expect((await call(new Request('https://hub/arm', { method: 'POST', headers: wrong }))).status).toBe(401);
    expect((await call(new Request('https://hub/poller/status', { headers: wrong }))).status).toBe(401);
    // The publish secret is not the arm secret.
    const publishSecret = { Authorization: 'Bearer test-secret' };
    expect((await call(new Request('https://hub/poller/status', { headers: publishSecret }))).status).toBe(401);
  });

  it('report an idle poller', async () => {
    const res = await call(new Request('https://hub/poller/status', { headers: { Authorization: 'Bearer arm-secret' } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ game: null, alarm: null, dispatch: null, inMemory: false });
  });

  it('keeps shadow runs out of real rooms', () => {
    expect(shadowRoomKey('22600369')).toBe('9022600369');
  });
});
