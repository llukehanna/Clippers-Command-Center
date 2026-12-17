// workers/live-hub/src/index.ts
// Live v2 push hub (spec §6.1): fans' browsers hold a WebSocket per game, fed
// by the live poller (a LivePoller Durable Object in this Worker, armed hourly
// by cron-hub through POST /arm) or by an external publisher (the manual
// game-night runner, the app's /api/cron/poll-live). Routing, auth and origin
// checks live here; each game's state and sockets live in a GameRoom.

import { WorkerEntrypoint } from 'cloudflare:workers';
import { GameRoom, isWebSocketUpgrade } from './game-room';
import { gameKey } from './keys';
import { dispatchWorkflow, LEAD_MINUTES, LivePoller } from './live-poller';
import { espnRulesOutGame, fetchJsonStrict } from '../../../scripts/lib/espn-gate';

export { GameRoom, LivePoller, gameKey };

/** ESPN first: a day with no Clippers game near never wakes the poller object or the database. */
async function arm(env: Env): Promise<unknown> {
  if (await espnRulesOutGame(Date.now(), LEAD_MINUTES, fetchJsonStrict)) return { state: 'no-game' };
  return env.LIVE_POLLER.getByName('lac').arm();
}

/**
 * cron-hub's service-job contract (RPC through a service binding, no secret,
 * no hostname). Ready for when cron-hub binds this Worker; until then its
 * ccc-game-night job POSTs /arm.
 */
export class CronHub extends WorkerEntrypoint<Env> {
  async run(_event: { scheduledTime: number; cron: string; job: string }): Promise<unknown> {
    return arm(this.env);
  }
}

const MAX_BODY_BYTES = 512 * 1024;
const NBA_PROBE_URL = 'https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json';
const NBA_HEADERS = {
  Accept: 'application/json',
  Referer: 'https://www.nba.com/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

export function isAllowedOrigin(origin: string | null, allowed: string): boolean {
  if (!origin) return false;
  return allowed.split(',').map((s) => s.trim()).filter(Boolean).includes(origin);
}

function authorized(request: Request, secret: string | undefined): boolean {
  if (!secret) return false;
  const got = request.headers.get('Authorization') ?? '';
  const want = `Bearer ${secret}`;
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= got.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

async function probeNba(): Promise<Response> {
  const started = Date.now();
  const res = await fetch(NBA_PROBE_URL, { headers: NBA_HEADERS });
  const bytes = (await res.arrayBuffer()).byteLength;
  return Response.json({ status: res.status, bytes, ms: Date.now() - started });
}

export default {
  async fetch(request: Request, env: Env, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const [, route, id] = url.pathname.split('/');

    if (url.pathname === '/health') return new Response('ok');

    if (route === 'probe' && id === 'nba' && request.method === 'GET') {
      if (!authorized(request, env.LIVE_HUB_SECRET)) return new Response('unauthorized', { status: 401 });
      return probeNba();
    }

    // cron-hub, hourly in game hours.
    if (route === 'arm' && request.method === 'POST') {
      if (!authorized(request, env.LIVE_ARM_SECRET)) return new Response('unauthorized', { status: 401 });
      return Response.json(await arm(env));
    }

    // Admin: GET /poller/status, POST /poller/stop, POST /poller/start?game=<row id>&shadow=1,
    // POST /poller/start?espn=<event>&home=&away=&date= (shadow), POST /poller/test-dispatch.
    // ?object=shadow addresses the shadow instance (start with shadow=1 uses it), ?object=espn the
    // ESPN-only one (start with espn=).
    if (route === 'poller') {
      if (!authorized(request, env.LIVE_ARM_SECRET)) return new Response('unauthorized', { status: 401 });
      const object = url.searchParams.get('object');
      const shadow = url.searchParams.get('shadow') === '1' || object === 'shadow';
      const poller = env.LIVE_POLLER.getByName(object === 'espn' ? 'espn' : shadow ? 'shadow' : 'lac');
      if (id === 'status' && request.method === 'GET') return Response.json(await poller.status());
      if (id === 'stop' && request.method === 'POST') return Response.json(await poller.stop());
      // Checks GH_DISPATCH_TOKEN end to end by starting a pregame insights refresh (harmless, ~2 min).
      if (id === 'test-dispatch' && request.method === 'POST') {
        return Response.json(await dispatchWorkflow(env, 'game-night.yml', { mode: 'pregame' }));
      }
      // Shadow run of any ESPN game: ?espn=<event id>&home=<NBA tricode>&away=<tricode>&date=<ET YYYY-MM-DD>.
      const espn = url.searchParams.get('espn');
      if (id === 'start' && request.method === 'POST' && espn !== null) {
        const [home, away, date] = ['home', 'away', 'date'].map((k) => url.searchParams.get(k) ?? '');
        if (!/^\d{6,12}$/.test(espn) || !/^[A-Z]{3}$/.test(home) || !/^[A-Z]{3}$/.test(away) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
          return new Response('bad espn game', { status: 400 });
        }
        return Response.json(await env.LIVE_POLLER.getByName('espn').startEspn({ eventId: espn, home, away, date }));
      }
      if (id === 'start' && request.method === 'POST') {
        const game = url.searchParams.get('game') ?? '';
        if (!/^\d{1,12}$/.test(game)) return new Response('bad game', { status: 400 });
        return Response.json(await poller.start({ gameDbId: game, shadow }));
      }
      return new Response('not found', { status: 404 });
    }

    if (route === 'publish' && request.method === 'POST') {
      if (!authorized(request, env.LIVE_HUB_SECRET)) return new Response('unauthorized', { status: 401 });
      const key = id ? gameKey(id) : null;
      if (!key) return new Response('bad game id', { status: 400 });
      const body = await request.text();
      if (body.length > MAX_BODY_BYTES) return new Response('too large', { status: 413 });
      return env.GAME_ROOM.getByName(key).fetch(new Request('https://room/publish', { method: 'POST', body }));
    }

    if (route === 'ws' && request.method === 'GET') {
      if (!isWebSocketUpgrade(request)) return new Response('expected websocket', { status: 426 });
      if (!isAllowedOrigin(request.headers.get('Origin'), env.ALLOWED_ORIGINS)) {
        return new Response('forbidden origin', { status: 403 });
      }
      const key = id ? gameKey(id) : null;
      if (!key) return new Response('bad game id', { status: 400 });
      return env.GAME_ROOM.getByName(key).fetch(request);
    }

    return new Response('not found', { status: 404 });
  },
} satisfies ExportedHandler<Env>;
