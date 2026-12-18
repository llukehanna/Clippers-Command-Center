# Live Hub

The Live Hub is the central push server for Live v2, and since December 2026 it also runs the game-night live poller. Fans' browsers connect via WebSocket to receive real-time game updates. Each game maintains its own isolated message stream with a 150-second replay window for reconnecting clients.

## Live poller

`src/live-poller.ts` (Durable Object `LivePoller`, one instance named `lac`) polls the Clippers game on Cloudflare, replacing the GitHub Actions runner (`scripts/game-night.ts`, now a manual fallback):

1. **Arm.** cron-hub POSTs `/arm` hourly at 20 past, 15:00–05:59 UTC (job `ccc-game-night`). The Worker asks ESPN's scoreboard first; only with a Clippers game within 5 h does the object query Neon (`findLiveCandidates`) and store the game. Re-arming an armed game skips the database and restarts the alarm if none is set (a watchdog). After a final, ESPN keeps listing the game in that window for up to 4 h from tip; the object remembers the game it finished (`last-done`) and answers `done` without querying Neon until the game leaves the window.
2. **Pregame.** At tip − 75 min it dispatches `game-night.yml` with `mode=pregame` (pregame insights with the fresher line and injuries; ~2 Actions minutes).
3. **Poll.** From tip − 10 min, alarms run ticks of `scripts/lib/live-poller.ts` (ESPN feeds, the adaptive 2–30 s cadence) and write `live_state` through Hyperdrive (`HYPERDRIVE_LIVE`), publishing to this Worker's `GameRoom` directly (no HTTP hop). The poller, its Neon connection and its cached feeds stay in memory between alarms (a timer spanning each gap keeps the object from hibernating). After a restart or deploy the next alarms rebuild it from `live_state`'s seq.

   Every invocation has to fit the free plan's 10 ms of CPU, so work is spread over alarms that run back to back: the cold start takes about eight (connect, model inputs, the ESPN game context with the ~4,000 player names indexed 1,000 per alarm, the poller), and a changed ESPN summary takes five (fetch; parse the sections before `plays`; parse the changed plays and the rest; convert to play-by-play and box score; build, save and publish). An unchanged summary (ESPN's CDN holds a body ~9 s, so most 3 s polls) costs one short alarm: the body is compared, nothing is parsed and the built state is reused. Plays already parsed are kept: only plays from the first one ESPN changed onward are parsed again.
4. **Final.** Once the final state is saved it dispatches `post-game.yml` (box scores, play-by-play, stats, insights) once per game (`postgame-sent:<game>` flag; retried for 30 min on failure) and stops. A game missing from the scoreboard 30 min after tip, or not final 6 h after tip, is dropped; the nightly post-game run covers it.

Secrets (`npx wrangler secret put <NAME>` in this folder):

- `LIVE_ARM_SECRET`: cron-hub's bearer for `/arm` and `/poller/*` (cron-hub secret `CCC_LIVE_ARM_SECRET`, local copy in the repo's `.env.local`).
- `GH_DISPATCH_TOKEN`: fine-grained token, Actions read & write on `llukehanna/Clippers-Command-Center` (the same kind as cron-hub's `CCC_GH_DISPATCH_TOKEN`). Without it the poller still polls; post-game then waits for cron-hub's nightly 10:00 UTC run and the pregame refresh is skipped.
- Optional `LIVE_SOURCE=nba` tries cdn.nba.com before ESPN (it has refused every non-nba.com client since Oct 2026).

Admin (bearer `LIVE_ARM_SECRET`):

```bash
curl -H "Authorization: Bearer $LIVE_ARM_SECRET" https://live.lukehanna.com/poller/status
# Check GH_DISPATCH_TOKEN (starts a pregame insights refresh, game-night.yml mode=pregame):
curl -X POST -H "Authorization: Bearer $LIVE_ARM_SECRET" https://live.lukehanna.com/poller/test-dispatch
curl -X POST -H "Authorization: Bearer $LIVE_ARM_SECRET" https://live.lukehanna.com/poller/stop
# Shadow run of one all_games row (polls and publishes to room 90<gameId>, writes nothing, dispatches nothing):
curl -X POST -H "Authorization: Bearer $LIVE_ARM_SECRET" "https://live.lukehanna.com/poller/start?game=<all_games.game_id>&shadow=1"
curl -H "Authorization: Bearer $LIVE_ARM_SECRET" "https://live.lukehanna.com/poller/status?object=shadow"
# Shadow run of any game from ESPN alone (no all_games row; NBA tricodes, US Eastern date), to measure CPU on nights without a Clippers game:
curl -X POST -H "Authorization: Bearer $LIVE_ARM_SECRET" "https://live.lukehanna.com/poller/start?espn=<ESPN event id>&home=MIN&away=LAL&date=2026-12-16"
curl -H "Authorization: Bearer $LIVE_ARM_SECRET" "https://live.lukehanna.com/poller/status?object=espn"
```

`npx wrangler tail ccc-live-hub --format json` shows each alarm's `cpuTime`; shadow runs log the prefetch stage of each alarm (`stage fetched`, `parsing`, `parsed`, `ready`, `scoreboard`).

Fallback: if the poller is broken during a game, stop it (`/poller/stop`), then `gh workflow run game-night.yml --ref main` runs the old GitHub runner for that game.

### Free-plan budget (per Clippers game day)

Limits checked against the Cloudflare docs on 2026-12-16 (Workers Free, Durable Objects Free, Hyperdrive Free). The cadence is 3 s while live (ESPN's floor), 8 s at stoppages, 30 s early halftime and pregame: about 2,500 ticks for a 2 h 45 min game.

| Limit (free plan) | Poller use per game day | Notes |
| --- | --- | --- |
| Workers requests, 100k/day account-wide | ~15 `/arm` + ~4k alarm and publish invocations if they count here too | Account peak ~37k/day before this; ≤ 41k with it |
| Durable Object requests, 100k/day | ~20 alarms/min in live play (measured), 1–2/min in breaks: ~3.5k alarms + ~0.5k GameRoom publishes + fan sockets | ~5k |
| Durable Object duration, 13,000 GB-s/day | object in memory tip − 10 min → final, ~3 h × 0.125 GB ≈ 1,350 GB-s | GameRoom sockets hibernate (free) |
| CPU, 10 ms per invocation | measured on Cloudflare (Dec 16, two live games, warm): p50 2 ms, p99 9 ms, 1 of 203 alarms at 11 ms; cold start split over ~10 alarms of ≤ 8 ms plus one connect alarm | a changed ESPN summary is fetched, parsed (two halves), converted and built over five alarms; an unchanged one costs one. No `exceededCpu` outcome seen. Shadow runs log each alarm's stage; `wrangler tail --format json` gives its `cpuTime` |
| Subrequests, 50 per invocation | ≤ 5 per tick (ESPN summary, scoreboard once a minute, 3 queries, publish) | |
| Hyperdrive queries, 100k/day | ~3 per saved state (live_state, all_games, app_kv) ≈ 6k + setup | the app's `/api/live` uses the same quota |
| Neon, 100 CU-h/month | unchanged: compute is awake during the game either way, ~3 h × 0.25 CU ≈ 0.75 CU-h per game, ~11 CU-h/month | the poller writes no more often than the runner did; idle hours never touch Neon (ESPN gate) |
| Workers Logs, 0.5 GB/day ingestion | ~5k invocation events + a few log lines per game, ~10 MB | the poller logs only arming, every 100th save, final and errors |
| GitHub Actions minutes | ~2 (pregame) + post-game per game; game night itself 0 | was ~1,700 min/day of runners sleeping |


## Endpoints

The hub exposes the following HTTP/WebSocket endpoints:

### `GET /health`
Health check. Returns `200 ok`.

### `POST /arm`
cron-hub's hourly trigger for the live poller (see above). Requires `Authorization: Bearer $LIVE_ARM_SECRET`. Returns `{"state":"no-game"}` when ESPN shows no Clippers game within 5 h, otherwise the poller's answer (`none`, `done` or `armed` with the game and next alarm).

### `GET /poller/status`, `POST /poller/stop`, `POST /poller/start?game=<id>&shadow=1`
Live poller admin (see above). Same bearer as `/arm`.

### `POST /publish/:gameId`
Publish a live state message to game `:gameId`. Requires `Authorization: Bearer $LIVE_HUB_SECRET` header.

**Request body:** JSON keyframe or delta object. A keyframe must have integer `seq`, valid `doc.fetched_at` (ISO 8601 timestamp parseable by `Date.parse()`). A delta must have integer `seq` and `base_seq`.

**Responses:**
- `204 No Content` — message accepted
- `400 Bad Request` — malformed JSON, non-object body, missing `seq`, invalid `doc.fetched_at`, or invalid game ID
- `401 Unauthorized` — missing or incorrect secret
- `409 Conflict` — delta whose `base_seq` is not the latest stored seq, or whose `seq` is not strictly greater; or keyframe whose `seq` is ≤ the latest stored seq and whose `doc.fetched_at` is not newer than the newest stored keyframe's
- `413 Payload Too Large` — body exceeds 512 KB

### `GET /ws/:gameId`
Upgrade to WebSocket for game `:gameId`. Requires an `Origin` header matching `ALLOWED_ORIGINS`.

**Responses:**
- `101 Switching Protocols` — WebSocket established; client receives the replay history and all new messages
- `400 Bad Request` — invalid game ID
- `403 Forbidden` — origin not allowed
- `426 Upgrade Required` — not a WebSocket upgrade request

**Client protocol:**
- Send `'ping'` to receive auto `'pong'`
- Send `'resync'` (at most once per 5 seconds per socket) to re-receive the entire replay history

### `GET /probe/nba`
Probe NBA CDN reachability. Requires `Authorization: Bearer $LIVE_HUB_SECRET` header.

**Response:** JSON object with `status` (HTTP status from NBA CDN), `bytes` (response size), and `ms` (round-trip time).

## Runbook

### Initial Setup

**1. Deploy for the first time:**
```bash
cd workers/live-hub
npx wrangler login
npx wrangler deploy
```

**2. Set the secret:**

Generate it once and use the same value in all three places:

```bash
SECRET=$(openssl rand -hex 32)
echo "$SECRET" | npx wrangler secret put LIVE_HUB_SECRET   # the Worker
echo "$SECRET"                                             # copy for the next two
```

- **GitHub Actions:** repo secret `LIVE_HUB_SECRET` (the game-night runner publishes with it).
- **App Worker:** `npx wrangler secret put LIVE_HUB_SECRET` in the repo root (worker `clippers-command-center`; manual `/api/cron/poll-live` ticks publish with it).

### Health & Monitoring

**Check hub health:**
```bash
curl https://live.lukehanna.com/health
```

**Probe NBA CDN reachability:**
```bash
curl -H "Authorization: Bearer $LIVE_HUB_SECRET" https://live.lukehanna.com/probe/nba
```

**View real-time logs:**
```bash
npx wrangler tail
```

### Testing

**Publish a test keyframe to game 1:**
```bash
curl -X POST \
  -H "Authorization: Bearer $LIVE_HUB_SECRET" \
  -H "Content-Type: application/json" \
  -d '{"kind":"keyframe","seq":1,"doc":{"seq":1,"fetched_at":"2026-10-01T00:00:00Z"}}' \
  https://live.lukehanna.com/publish/1
```

**Connect a WebSocket in the browser console** (from https://clippers.lukehanna.com):
```javascript
const ws = new WebSocket('wss://live.lukehanna.com/ws/1');
ws.onmessage = (e) => console.log(e.data);
```
