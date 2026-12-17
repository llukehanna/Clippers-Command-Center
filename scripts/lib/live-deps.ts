// scripts/lib/live-deps.ts
// Real I/O for the live poller: NBA CDN fetchers (ESPN when the CDN refuses
// us) and the live_state store.

import type { Sql } from 'postgres';
import {
  fetchBoxscoreConditional,
  fetchPlayByPlayConditional,
  fetchScoreboard,
  NbaHttpError,
  type CondResult,
} from './nba-live-client';
import {
  actionsConverter,
  athleteNames,
  fetchEspnScoreboard,
  fetchEspnSummary,
  loadPersonIdResolver,
  espnSummaryUrl,
  memoEspnGet,
  nameIndex,
  loadPlayerNames,
  toActions,
  toBoxResponse,
  toBoxscore,
  toPbpResponse,
  toScoreboard,
  type EspnSummaryJson,
  type PersonIdResolver,
} from './espn-live-client';
import type { PollerDeps } from './live-poller';

export { loadPersonIdResolver };
import { saveLiveMoment, saveLiveState } from './live-store';
import { hubPublisherFromEnv, saveThenPublish, type Publisher } from './live-publish';

/** PollerDeps plus the hub publisher itself, so a caller can flush() it before exiting. */
export interface NbaPollerDeps extends PollerDeps {
  hub: Publisher | null;
}

type Feeds = Pick<PollerDeps, 'fetchScoreboard' | 'fetchPbp' | 'fetchBox'>;

export const nbaFeeds: Feeds = {
  fetchScoreboard,
  fetchPbp: fetchPlayByPlayConditional,
  fetchBox: fetchBoxscoreConditional,
};

// ESPN serves play-by-play and the box score in one summary document; one
// fetch serves both feeds within a tick, and ESPN is never asked more often
// than this (the poller honours it like a CDN max-age).
const ESPN_SUMMARY_REUSE_MS = 1_500;
const ESPN_MIN_INTERVAL_MS = 3_000;
// Scoreboard fetched ahead (EspnFeeds.prefetch): served if younger than this,
// fetched once the poller's last ask is this old (it asks once a minute while
// live), or every tick while it asks every tick (asks closer than this).
const SB_AHEAD_FRESH_MS = 10_000;
const SB_AHEAD_AFTER_MS = 55_000;
const SB_EVERY_TICK_MS = 40_000;

export interface EspnGameContext {
  homeTricode: string;
  awayTricode: string;
  gameDate: string; // US Eastern, YYYY-MM-DD
  resolve: PersonIdResolver;
}

const NAME_SLICE = 1_000;

/**
 * The game context, loadable in steps for the Workers poller: step() runs the
 * queries, then indexes the players' names a slice per call, and resolves
 * true when done; load() finishes whatever is left.
 */
type ContextGame = { home: string; away: string; game_date: string };

function espnContextSteps(sql: Sql, gameDbId: string, known?: ContextGame) {
  let loaded: { game: ContextGame; index: ReturnType<typeof nameIndex> } | null = null;
  async function query() {
    const [game] = known ? [known] : await sql<ContextGame[]>`
      SELECT h.abbreviation AS home, a.abbreviation AS away, g.game_date::text AS game_date
      FROM all_games g
      JOIN teams h ON h.team_id = g.home_team_id
      JOIN teams a ON a.team_id = g.away_team_id
      WHERE g.game_id = ${gameDbId}::bigint
    `;
    if (!game) throw new Error(`game ${gameDbId} not found`);
    loaded = { game, index: nameIndex(await loadPlayerNames(sql)) };
    return loaded;
  }
  return {
    async step(): Promise<boolean> {
      if (!loaded) {
        await query();
        return false;
      }
      return loaded.index.step(NAME_SLICE);
    },
    async load(): Promise<EspnGameContext> {
      const { game, index } = loaded ?? (await query());
      return { homeTricode: game.home, awayTricode: game.away, gameDate: game.game_date, resolve: index.resolver() };
    },
  };
}

/**
 * ESPN feeds plus two hooks for the Workers poller, which spreads CPU over
 * invocations: prime() loads the game context (players by name) ahead of the
 * first fetch, a step per call when the feeds were given one, and resolves
 * true once it is loaded; prefetch() advances a changed summary one step per
 * call: 'fetched' (body fetched), 'parsing' (half parsed), 'parsed', then
 * 'ready' (converted, so the tick that follows within ESPN_SUMMARY_REUSE_MS
 * only builds the state). It resolves null when the body is unchanged: the
 * tick reuses the parsed summary. 'scoreboard': it fetched the scoreboard
 * ahead of the poller's next ask.
 */
export type PrefetchStep = 'scoreboard' | 'fetched' | 'parsing' | 'parsed' | 'ready' | null;
export type EspnFeeds = Feeds & { prime(): Promise<boolean>; prefetch(): Promise<PrefetchStep> };

/** known: the game's teams (NBA tricodes) and US Eastern date, for a game not in all_games (shadow runs). */
export function espnFeeds(sql: Sql, gameDbId: string, nbaGameId: string, now: () => number = Date.now, known?: ContextGame): EspnFeeds {
  const context = espnContextSteps(sql, gameDbId, known);
  return espnFeedsWith(context.load, nbaGameId, now, context.step);
}

/** ESPN feeds for any game the context names (the dry run uses this for games not in all_games). */
export function espnFeedsWith(
  load: () => Promise<EspnGameContext>,
  nbaGameId: string,
  now: () => number = Date.now,
  primeStep?: () => Promise<boolean>,
): EspnFeeds {
  let context: Promise<EspnGameContext> | null = null;
  const ctx = () => (context ??= load().catch((err) => {
    context = null; // retry next tick
    throw err;
  }));
  let eventId: string | null = null;
  let summary: { at: number; json: EspnSummaryJson } | null = null;
  // Unchanged bodies come back as the same objects, and every conversion
  // below is cached per object, so an unchanged feed yields the same
  // scoreboard, actions and box references (the poller then skips its rebuild).
  const get = memoEspnGet();
  const scoreboards = new WeakMap<object, ReturnType<typeof toScoreboard>>();

  async function fetchSb() {
    const c = await ctx();
    const json = await fetchEspnScoreboard(c.gameDate, get);
    let converted = scoreboards.get(json);
    if (!converted) {
      converted = toScoreboard(json, { nbaGameId, homeTricode: c.homeTricode, awayTricode: c.awayTricode });
      scoreboards.set(json, converted);
    }
    if (converted.match) eventId = converted.match.espnEventId;
    return converted.scoreboard;
  }

  // The poller asks for the scoreboard every tick before the tip and once a
  // minute after. prefetch() fetches it ahead, in an alarm of its own, when
  // the next ask is due; the ask then takes that copy if it is fresh.
  let sbAsked: number | null = null;
  let sbAskedBefore: number | null = null;
  let sbAhead: { at: number; value: Awaited<ReturnType<typeof fetchSb>> } | null = null;
  const sbAheadFresh = () => sbAhead !== null && now() - sbAhead.at < SB_AHEAD_FRESH_MS;
  function sbDue(): boolean {
    if (sbAsked === null || sbAheadFresh()) return false;
    const everyTick = sbAskedBefore !== null && sbAsked - sbAskedBefore < SB_EVERY_TICK_MS;
    return everyTick || now() - sbAsked >= SB_AHEAD_AFTER_MS;
  }
  async function askScoreboard() {
    sbAskedBefore = sbAsked;
    sbAsked = now();
    if (sbAheadFresh()) {
      const value = sbAhead!.value;
      sbAhead = null;
      return value;
    }
    sbAhead = null;
    return fetchSb();
  }

  async function getSummary(): Promise<EspnSummaryJson> {
    if (!eventId) await fetchSb();
    if (!eventId) throw new Error('ESPN scoreboard has no matching game');
    if (summary && now() - summary.at < ESPN_SUMMARY_REUSE_MS) return summary.json;
    const json = await fetchEspnSummary(eventId, get);
    summary = { at: now(), json };
    return json;
  }

  const ok = <T>(body: T): CondResult<T> =>
    ({ status: 200, body, validators: {}, freshness: { maxAgeMs: ESPN_MIN_INTERVAL_MS, ageMs: 0 } });

  // fetchPbp and fetchBox share one summary per tick: convert it once
  // (CPU matters on the Workers poller's 10 ms budget).
  const converted = new WeakMap<EspnSummaryJson, ReturnType<typeof toActions>>();
  const convertActions = actionsConverter(); // reuses unchanged plays' actions
  async function actionsOf(json: EspnSummaryJson) {
    let actions = converted.get(json);
    if (!actions) {
      actions = convertActions(json, (await ctx()).resolve, athleteNames(json));
      converted.set(json, actions);
    }
    return actions;
  }
  const pbps = new WeakMap<EspnSummaryJson, ReturnType<typeof toPbpResponse>>();
  let stage: 'fetched' | 'parsing' | 'parsed' | null = null; // how far prefetch() has taken a changed body
  const boxes = new WeakMap<EspnSummaryJson, ReturnType<typeof toBoxResponse>>();

  return {
    async prime() {
      if (primeStep && !(await primeStep())) return false;
      await ctx();
      return true;
    },
    async prefetch(): Promise<PrefetchStep> {
      if (stage === 'fetched' && eventId && get.parseAhead(espnSummaryUrl(eventId))) {
        stage = 'parsing';
        return 'parsing';
      }
      if (stage === 'fetched' || stage === 'parsing') {
        stage = 'parsed';
        summary = null;
        await getSummary(); // finishes parsing the held body
        return 'parsed';
      }
      if (stage === 'parsed') {
        stage = null;
        if (summary) summary.at = now();
        await this.fetchPbp(nbaGameId);
        await this.fetchBox(nbaGameId).catch(() => {}); // no box yet: the tick retries it
        return 'ready';
      }
      if (sbDue()) {
        sbAhead = { at: now(), value: await fetchSb() };
        return 'scoreboard';
      }
      if (!eventId) await fetchSb();
      if (!eventId) throw new Error('ESPN scoreboard has no matching game');
      if (await get.fetchAhead(espnSummaryUrl(eventId))) {
        stage = 'fetched';
        return 'fetched';
      }
      if (summary) summary.at = now(); // unchanged: the tick reuses the parsed summary
      return null;
    },
    fetchScoreboard: askScoreboard,
    async fetchPbp() {
      const json = await getSummary();
      let pbp = pbps.get(json);
      if (!pbp) {
        pbp = toPbpResponse(nbaGameId, await actionsOf(json));
        pbps.set(json, pbp);
      }
      return ok(pbp);
    },
    async fetchBox() {
      const json = await getSummary();
      let box = boxes.get(json);
      if (!box) {
        const game = toBoxscore(json, nbaGameId, (await ctx()).resolve, await actionsOf(json));
        if (!game) throw new Error('ESPN summary has no box score yet');
        box = toBoxResponse(game);
        boxes.set(json, box);
      }
      return ok(box);
    },
  };
}

/**
 * NBA CDN first; the first 403 switches every feed to ESPN for the rest of the
 * run (cdn.nba.com liveData has refused all clients since late October 2026).
 * LIVE_SOURCE=espn skips the CDN entirely.
 */
export function fallbackFeeds(primary: Feeds, backup: Feeds, startOnBackup = false, log: (m: string) => void = () => {}): Feeds {
  let onBackup = startOnBackup;
  async function via<K extends keyof Feeds>(k: K, args: Parameters<Feeds[K]>): Promise<Awaited<ReturnType<Feeds[K]>>> {
    type Fn = (...a: Parameters<Feeds[K]>) => Promise<Awaited<ReturnType<Feeds[K]>>>;
    if (!onBackup) {
      try {
        return await (primary[k] as Fn)(...args);
      } catch (err) {
        if (!(err instanceof NbaHttpError && err.status === 403)) throw err;
        log(`NBA CDN refused ${k} (403); using ESPN for the rest of this game`);
        onBackup = true;
      }
    }
    return (backup[k] as Fn)(...args);
  }
  return {
    fetchScoreboard: () => via('fetchScoreboard', []),
    fetchPbp: (...a) => via('fetchPbp', a),
    fetchBox: (...a) => via('fetchBox', a),
  };
}

export function nbaPollerDeps(sql: Sql, gameDbId: string, nbaGameId: string): NbaPollerDeps {
  const hub = hubPublisherFromEnv(nbaGameId);
  const log = (msg: string) => console.log(`[live] ${msg}`);
  const feeds = fallbackFeeds(nbaFeeds, espnFeeds(sql, gameDbId, nbaGameId), process.env.LIVE_SOURCE === 'espn', log);
  return {
    ...feeds,
    saveState: (doc) => saveThenPublish(doc, (d) => saveLiveState(sql, gameDbId, d), hub),
    saveMoment: (doc, reason) => saveLiveMoment(sql, gameDbId, doc, reason),
    now: Date.now,
    log,
    hub,
  };
}
