// scripts/lib/nba-live-client.ts
// NBA CDN live data HTTP client + clock parsing utilities.
// Fallback: stats.nba.com box score when CDN returns 403.

import type {
  NBAScoreboardResponse,
  NBABoxscoreResponse,
  NBAPlayByPlayResponse,
  BoxscoreGame,
  BoxscoreTeam,
  BoxscorePlayer,
  TeamStatistics,
} from '../../src/lib/types/live.js';

const NBA_CDN = 'https://cdn.nba.com/static/json/liveData';
const NBA_STATS = 'https://stats.nba.com/stats';
const REQUEST_TIMEOUT_MS = 15_000;

/** Headers required to avoid 403 from NBA CDN (expects browser-like requests). */
const NBA_CDN_HEADERS: HeadersInit = {
  Accept: 'application/json',
  Referer: 'https://www.nba.com/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
};

/** Headers for stats.nba.com (fallback box score). */
const NBA_STATS_HEADERS: HeadersInit = {
  Accept: 'application/json',
  Referer: 'https://stats.nba.com/',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  'x-nba-stats-origin': 'stats',
  'x-nba-stats-token': 'true',
};

// ── Clock parsing utilities ───────────────────────────────────────────────────

/**
 * Converts NBA ISO 8601 gameClock ("PT04M32.00S") to display format "4:32".
 * Returns "0:00" for empty string (game not in progress) or invalid input.
 */
export function parseNBAClock(isoClock: string): string {
  const match = isoClock.match(/PT(\d+)M([\d.]+)S/);
  if (!match) return '0:00';
  const min = parseInt(match[1], 10);
  const sec = Math.floor(parseFloat(match[2]));
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

/**
 * Converts NBA ISO 8601 gameClock to seconds remaining in the period.
 * Used to build ScoringEvent.event_time_seconds from play-by-play actions.
 * Returns 0 for empty string or invalid input.
 */
export function clockToSecondsRemaining(isoClock: string): number {
  // Memoized: the live poller's state build reads every action's clock several
  // times per tick, and a game has only a few hundred distinct clock strings.
  let sec = clockSecs.get(isoClock);
  if (sec === undefined) {
    const match = isoClock.match(/PT(\d+)M([\d.]+)S/);
    sec = match ? parseInt(match[1], 10) * 60 + Math.floor(parseFloat(match[2])) : 0;
    if (clockSecs.size >= CLOCK_MEMO_MAX) clockSecs.clear();
    clockSecs.set(isoClock, sec);
  }
  return sec;
}
const clockSecs = new Map<string, number>();
const CLOCK_MEMO_MAX = 10_000;

// ── NBA CDN fetch ─────────────────────────────────────────────────────────────

/** Fetches today's scoreboard from NBA CDN. */
export async function fetchScoreboard(): Promise<NBAScoreboardResponse> {
  return nbaGet('/scoreboard/todaysScoreboard_00.json');
}

/**
 * Fetches full live boxscore for a specific game. Tries CDN first; on 403 uses stats.nba.com fallback.
 * @param gameId - ID used for CDN (may be BDL/internal id from games.nba_game_id).
 * @param statsNbaGameId - Official NBA GameID for stats.nba.com (e.g. from scoreboard game.gameId). Use this when gameId is BDL id so the fallback gets the correct 10-char NBA id.
 */
export async function fetchBoxscore(
  gameId: string,
  statsNbaGameId?: string
): Promise<NBABoxscoreResponse> {
  const path = `/boxscore/boxscore_${gameId}.json`;
  const url = `${NBA_CDN}${path}`;
  console.log(`[nba-live] Box score URL: ${url}`);
  try {
    const out = await nbaGet<NBABoxscoreResponse>(path);
    console.log('[nba-live] Box score source: cdn.nba.com');
    return out;
  } catch (err) {
    const msg = (err as Error).message ?? '';
    if (msg.includes('403') || msg.includes('CDN 403')) {
      const gid = statsNbaGameId ?? normalizeGameIdForStatsNba(gameId);
      console.log(
        `[nba-live] Box score source: stats.nba.com (fallback); source game id: ${gameId}, mapped stats.nba.com GameID: ${gid}`
      );
      return fetchBoxscoreStatsNba(gid);
    }
    throw err;
  }
}

// ── Stats.nba.com fallback (boxscore when CDN 403) ───────────────────────────

interface StatsNbaResultSet {
  name: string;
  headers: string[];
  rowSet: (string | number)[][];
}

/** Get the display name of a raw set (API may use 'name' or 'resultSetName'). */
function getSetName(raw: unknown): string {
  if (raw !== null && typeof raw === 'object') {
    const o = raw as Record<string, unknown>;
    if (typeof o.name === 'string') return o.name;
    if (typeof o.resultSetName === 'string') return o.resultSetName;
  }
  return '';
}

/** Normalize a raw result-set item to StatsNbaResultSet. Handles array resultSets; does not assume direct key access. */
function normalizeOneSet(raw: unknown): StatsNbaResultSet | null {
  if (raw === null || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const name = getSetName(raw);
  const headers = Array.isArray(o.headers) ? (o.headers as string[]) : [];
  const rowSet = Array.isArray(o.rowSet) ? (o.rowSet as (string | number)[][]) : [];
  return { name, headers, rowSet };
}

/** Log available set names from a resultSets array (no assumption about object-key access). */
function logAvailableSetNames(label: string, resultSets: unknown[]): void {
  const names = resultSets.map((s) => getSetName(s)).filter(Boolean);
  console.log(`[nba-live] stats.nba.com fallback: ${label} available set names: ${names.join(', ') || '(none)'}`);
}

/** Find a set by name (exact or trimmed/lower). Do not assume direct object-key access on resultSets. */
function findResultSetByName(resultSets: StatsNbaResultSet[], want: string): StatsNbaResultSet | null {
  const w = want.trim().toLowerCase();
  for (const s of resultSets) {
    const n = (s.name ?? '').trim().toLowerCase();
    if (n === w) return s;
  }
  return null;
}

function getResultSet(data: { resultSets: StatsNbaResultSet[] }, name: string): StatsNbaResultSet | null {
  return findResultSetByName(data.resultSets, name);
}

function rowToMap(rs: StatsNbaResultSet, row: (string | number)[]): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  rs.headers.forEach((h, i) => {
    out[h] = row[i] as string | number;
  });
  return out;
}

/** "32:15" -> "PT32M15.00S" for API/DB compatibility. */
function minToIso(min: string | number): string {
  const s = String(min ?? '0:00').trim();
  if (!s || s === '0:00' || s === '0') return 'PT0M00.00S';
  const [m, sec] = s.split(':').map((x) => parseInt(x, 10) || 0);
  return `PT${m}M${String(sec).padStart(2, '0')}.00S`;
}

function normalizeGameIdForStatsNba(gameId: string): string {
  const id = String(gameId).replace(/\D/g, '');
  if (id.length >= 10) return id.slice(0, 10);
  return id.padStart(10, '0');
}

const STATS_DEBUG_BODY_SNIP = 500;

interface StatsNbaDebugResult {
  url: string;
  status: number;
  contentType: string;
  bodyPreview: string;
  parsed: { resultSets?: StatsNbaResultSet[]; resultSet?: StatsNbaResultSet[] };
}

async function statsNbaGetDebug(path: string): Promise<StatsNbaDebugResult> {
  const url = `${NBA_STATS}${path}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: NBA_STATS_HEADERS,
    });
    const contentType = res.headers.get('content-type') ?? '';
    const text = await res.text();
    const bodyPreview = text.length > STATS_DEBUG_BODY_SNIP ? text.slice(0, STATS_DEBUG_BODY_SNIP) : text;
    let parsed: { resultSets?: StatsNbaResultSet[]; resultSet?: StatsNbaResultSet[] } = {};
    let hasResultSets = false;
    try {
      const json = JSON.parse(text) as { resultSets?: StatsNbaResultSet[]; resultSet?: StatsNbaResultSet[] };
      parsed = json;
      const sets = json?.resultSets ?? json?.resultSet;
      hasResultSets = Array.isArray(sets) && sets.length > 0;
      const hasResultSet = Array.isArray(json?.resultSet) && json.resultSet.length > 0;
      if (!hasResultSets && !hasResultSet) {
        console.warn(
          `[nba-live] stats.nba.com DEBUG ${path.split('?')[0]} | URL: ${url} | HTTP ${res.status} | content-type: ${contentType} | resultSets/resultSet missing, body (first ${STATS_DEBUG_BODY_SNIP} chars): ${bodyPreview}`
        );
      }
      if (/^\s*text\/html/i.test(contentType) || (bodyPreview.trimStart().startsWith('<') && bodyPreview.includes('</'))) {
        console.warn(
          `[nba-live] stats.nba.com DEBUG ${path.split('?')[0]} | URL: ${url} | HTTP ${res.status} | content-type: ${contentType} | response appears to be HTML/challenge, body (first ${STATS_DEBUG_BODY_SNIP} chars): ${bodyPreview}`
        );
      }
    } catch {
      console.warn(
        `[nba-live] stats.nba.com DEBUG ${path.split('?')[0]} | URL: ${url} | HTTP ${res.status} | content-type: ${contentType} | body not JSON, first ${STATS_DEBUG_BODY_SNIP} chars: ${bodyPreview}`
      );
    }
    console.log(
      `[nba-live] stats.nba.com DEBUG ${path.split('?')[0]} | URL: ${url} | HTTP ${res.status} | content-type: ${contentType} | resultSets present: ${hasResultSets}`
    );
    if (!res.ok) throw new Error(`stats.nba.com ${res.status}: ${path}`);
    return { url, status: res.status, contentType, bodyPreview, parsed };
  } finally {
    clearTimeout(timeout);
  }
}

/** Normalize response: accept resultSets or resultSet array; normalize each element to StatsNbaResultSet. */
function normalizeResultSets(raw: StatsNbaDebugResult): { resultSets: StatsNbaResultSet[] } {
  const rawSets = raw.parsed.resultSets ?? raw.parsed.resultSet ?? [];
  const arr = Array.isArray(rawSets) ? rawSets : [];
  const resultSets: StatsNbaResultSet[] = [];
  for (const item of arr) {
    const normalized = normalizeOneSet(item);
    if (normalized) resultSets.push(normalized);
  }
  return { resultSets };
}

/** Uses official NBA GameID (e.g. 0022400001) — do not pass BDL/internal id. */
async function fetchBoxscoreStatsNba(statsNbaGameId: string): Promise<NBABoxscoreResponse> {
  const gid = statsNbaGameId.length >= 10 ? statsNbaGameId.slice(0, 10) : statsNbaGameId.padStart(10, '0');
  const summaryPath = `/boxscoresummaryv2?GameID=${gid}`;
  const traditionalPath = `/boxscoretraditionalv2?GameID=${gid}&StartPeriod=0&EndPeriod=14&StartRange=0&EndRange=2147483647&RangeType=0`;

  const [summaryDebug, traditionalDebug] = await Promise.all([
    statsNbaGetDebug(summaryPath),
    statsNbaGetDebug(traditionalPath),
  ]);

  const summaryRaw = normalizeResultSets(summaryDebug);
  const traditionalRaw = normalizeResultSets(traditionalDebug);

  logAvailableSetNames('summary', summaryRaw.resultSets);
  logAvailableSetNames('traditional', traditionalRaw.resultSets);

  const gameSummary = getResultSet(summaryRaw, 'GameSummary');
  const lineScore = getResultSet(summaryRaw, 'LineScore');
  const playerStats = getResultSet(traditionalRaw, 'PlayerStats');
  const teamStats = getResultSet(traditionalRaw, 'TeamStats');

  const missing: string[] = [];
  if (!gameSummary?.rowSet?.length) missing.push('GameSummary');
  if (!playerStats) missing.push('PlayerStats');
  // TeamStats is optional — if empty, team aggregates fall back to emptyTeamStatistics()
  // and scores come from LineScore. Player box scores are still written correctly.
  if (missing.length > 0) {
    console.warn(
      `[nba-live] stats.nba.com fallback: missing named set(s) for GameID=${gid}: ${missing.join(', ')}`
    );
    throw new Error(`stats.nba.com fallback: missing result set(s): ${missing.join(', ')} for GameID=${gid}`);
  }
  if (teamStats && !teamStats.rowSet?.length) {
    console.warn(`[nba-live] stats.nba.com fallback: TeamStats present but empty for GameID=${gid} — using empty team aggregates`);
  }
  const gs = gameSummary!;
  const ps = playerStats!;

  const summaryRow = rowToMap(gs, gs.rowSet[0] as (string | number)[]);
  const homeTeamId = Number(summaryRow.HOME_TEAM_ID);
  const visitorTeamId = Number(summaryRow.VISITOR_TEAM_ID);

  // LineScore: one row per team; PTS_QTR1..4, PTS_OT1..10, PTS total
  const teamScoresByPeriod = new Map<
    number,
    { score: number; periods: Array<{ period: number; periodType: string; score: number }> }
  >();
  const lineScoreRows = (lineScore?.rowSet ?? []).map((r) =>
    rowToMap(lineScore!, r as (string | number)[])
  );
  const rowKeys = (r: Record<string, string | number>, k: string) => Number(r[k] ?? 0);
  for (const row of lineScoreRows) {
    const tid = Number(row.TEAM_ID);
    const periods: Array<{ period: number; periodType: string; score: number }> = [];
    for (let p = 1; p <= 4; p++) {
      periods.push({ period: p, periodType: 'REGULAR', score: rowKeys(row, `PTS_QTR${p}`) });
    }
    let periodNum = 5;
    for (let ot = 1; ot <= 10; ot++) {
      const pts = rowKeys(row, `PTS_OT${ot}`);
      if (pts === 0 && periodNum > 5) break;
      periods.push({ period: periodNum++, periodType: 'OVERTIME', score: pts });
    }
    teamScoresByPeriod.set(tid, { score: Number(row.PTS ?? 0), periods });
  }

  const teamStatsByTeamId = new Map<number, Record<string, string | number>>();
  if (teamStats?.rowSet?.length) {
    for (const row of teamStats.rowSet as (string | number)[][]) {
      const rowMap = rowToMap(teamStats, row);
      const tid = Number(rowMap.TEAM_ID);
      teamStatsByTeamId.set(tid, rowMap);
    }
  }

  function buildTeamStatistics(row: Record<string, string | number>): TeamStatistics {
    return {
      assists: Number(row.AST ?? 0),
      blocks: Number(row.BLK ?? 0),
      fieldGoalsAttempted: Number(row.FGA ?? 0),
      fieldGoalsMade: Number(row.FGM ?? 0),
      fieldGoalsPercentage: Number(row.FG_PCT ?? 0),
      foulsPersonal: Number(row.PF ?? 0),
      freeThrowsAttempted: Number(row.FTA ?? 0),
      freeThrowsMade: Number(row.FTM ?? 0),
      freeThrowsPercentage: Number(row.FT_PCT ?? 0),
      points: Number(row.PTS ?? 0),
      reboundsDefensive: Number(row.DREB ?? 0),
      reboundsOffensive: Number(row.OREB ?? 0),
      reboundsTotal: Number(row.REB ?? 0),
      steals: Number(row.STL ?? 0),
      threePointersAttempted: Number(row.FG3A ?? 0),
      threePointersMade: Number(row.FG3M ?? 0),
      threePointersPercentage: Number(row.FG3_PCT ?? 0),
      turnovers: Number(row.TO ?? 0),
    };
  }

  function buildBoxscoreTeam(
    teamId: number,
    teamName: string,
    teamTricode: string
  ): BoxscoreTeam {
    const tsRow = teamStatsByTeamId.get(teamId);
    const stats = tsRow ? buildTeamStatistics(tsRow) : emptyTeamStatistics();
    const scoreRec = teamScoresByPeriod.get(teamId);
    const score = scoreRec?.score ?? (tsRow ? Number(tsRow.PTS) : 0);
    const periods = scoreRec?.periods ?? [];
    const players: BoxscorePlayer[] = (ps.rowSet as (string | number)[][])
      .filter((row) => {
        const m = rowToMap(ps, row);
        return Number(m.TEAM_ID) === teamId;
      })
      .map((row, idx) => {
        const m = rowToMap(ps, row);
        const minStr = String(m.MIN ?? '0:00').trim();
        const played = minStr && minStr !== '0:00' && minStr !== '0' ? '1' : '0';
        const startPos = (m.START_POSITION as string) ?? '';
        return {
          status: 'ACTIVE',
          order: idx + 1,
          personId: Number(m.PLAYER_ID),
          jerseyNum: '',
          name: String(m.PLAYER_NAME ?? ''),
          nameI: String(m.PLAYER_NAME ?? ''),
          position: startPos,
          starter: startPos ? '1' : '0',
          oncourt: '0',
          played,
          statistics: {
            assists: Number(m.AST ?? 0),
            blocks: Number(m.BLK ?? 0),
            fieldGoalsAttempted: Number(m.FGA ?? 0),
            fieldGoalsMade: Number(m.FGM ?? 0),
            fieldGoalsPercentage: Number(m.FG_PCT ?? 0),
            foulsPersonal: Number(m.PF ?? 0),
            freeThrowsAttempted: Number(m.FTA ?? 0),
            freeThrowsMade: Number(m.FTM ?? 0),
            freeThrowsPercentage: Number(m.FT_PCT ?? 0),
            minutes: minToIso(minStr),
            minutesCalculated: minToIso(minStr),
            plus: 0,
            minus: 0,
            plusMinusPoints: Number(m.PLUS_MINUS ?? 0),
            points: Number(m.PTS ?? 0),
            reboundsDefensive: Number(m.DREB ?? 0),
            reboundsOffensive: Number(m.OREB ?? 0),
            reboundsTotal: Number(m.REB ?? 0),
            steals: Number(m.STL ?? 0),
            threePointersAttempted: Number(m.FG3A ?? 0),
            threePointersMade: Number(m.FG3M ?? 0),
            threePointersPercentage: Number(m.FG3_PCT ?? 0),
            turnovers: Number(m.TO ?? 0),
          },
        };
      });

    return {
      teamId,
      teamName,
      teamCity: '',
      teamTricode,
      score,
      periods,
      statistics: stats,
      players,
    };
  }

  function emptyTeamStatistics(): TeamStatistics {
    return {
      assists: 0,
      blocks: 0,
      fieldGoalsAttempted: 0,
      fieldGoalsMade: 0,
      fieldGoalsPercentage: 0,
      foulsPersonal: 0,
      freeThrowsAttempted: 0,
      freeThrowsMade: 0,
      freeThrowsPercentage: 0,
      points: 0,
      reboundsDefensive: 0,
      reboundsOffensive: 0,
      reboundsTotal: 0,
      steals: 0,
      threePointersAttempted: 0,
      threePointersMade: 0,
      threePointersPercentage: 0,
      turnovers: 0,
    };
  }

  // Team name/tricode: TeamStats when present, else LineScore or any PlayerStats
  // row (both carry TEAM_ABBREVIATION) — finalization resolves teams by tricode.
  const lineScoreByTeamId = new Map(lineScoreRows.map((r) => [Number(r.TEAM_ID), r]));
  function teamIdentity(teamId: number, fallbackName: string, fallbackTricode: string) {
    const ts = teamStatsByTeamId.get(teamId);
    const ls = lineScoreByTeamId.get(teamId);
    const psRow = (ps.rowSet as (string | number)[][])
      .map((row) => rowToMap(ps, row))
      .find((m) => Number(m.TEAM_ID) === teamId);
    const tricode = String(
      ts?.TEAM_ABBREVIATION ?? ls?.TEAM_ABBREVIATION ?? psRow?.TEAM_ABBREVIATION ?? fallbackTricode
    );
    const name = String(ts?.TEAM_NAME ?? ls?.TEAM_NICKNAME ?? fallbackName);
    return { name, tricode };
  }
  const home = teamIdentity(homeTeamId, 'Home', 'HOM');
  const away = teamIdentity(visitorTeamId, 'Away', 'AWY');

  const homeTeam = buildBoxscoreTeam(homeTeamId, home.name, home.tricode);
  const awayTeam = buildBoxscoreTeam(visitorTeamId, away.name, away.tricode);

  // GAME_STATUS_ID: 1 = scheduled, 2 = live, 3 = final. Finalization requires 3,
  // so default to 2 (not final) if the field is ever missing.
  const statusId = Number(summaryRow.GAME_STATUS_ID ?? 2) || 2;

  const game: BoxscoreGame = {
    gameId: gid,
    gameStatus: statusId,
    gameStatusText: String(summaryRow.GAME_STATUS_TEXT ?? (statusId === 3 ? 'Final' : 'In Progress')),
    period: 1,
    gameClock: '',
    gameTimeUTC: '',
    regulationPeriods: 4,
    homeTeam,
    awayTeam,
  };

  return {
    meta: {
      version: 1,
      code: 200,
      request: `boxscore_${gid}`,
      time: new Date().toISOString(),
    },
    game,
  };
}

/** Fetches play-by-play actions for a specific game. Used by poll-live for recent_scoring. */
export async function fetchPlayByPlay(gameId: string): Promise<NBAPlayByPlayResponse> {
  return nbaGet(`/playbyplay/playbyplay_${gameId}.json`);
}

// ── Conditional fetches (Live v2 runner) ─────────────────────────────────────

export interface Validators {
  etag?: string | null;
  lastModified?: string | null;
}

/** What the CDN says about how long this response stays fresh. */
export interface Freshness {
  maxAgeMs: number | null;
  ageMs: number;
}

export type CondResult<T> =
  | { status: 200; body: T; validators: Validators; freshness: Freshness }
  | { status: 304; validators: Validators; freshness: Freshness };

export class NbaHttpError extends Error {
  constructor(public readonly status: number, path: string) {
    super(`NBA CDN ${status}: ${path}`);
    this.name = 'NbaHttpError';
  }
}

export function parseFreshness(headers: Headers): Freshness {
  const m = (headers.get('cache-control') ?? '').match(/(?:^|,)\s*max-age=(\d+)/i);
  const age = Number(headers.get('age') ?? 0);
  return { maxAgeMs: m ? Number(m[1]) * 1000 : null, ageMs: Number.isFinite(age) ? age * 1000 : 0 };
}

/**
 * GET with If-None-Match / If-Modified-Since from the previous response.
 * A 304 means nothing changed since `prev`. Non-2xx/304 throws NbaHttpError.
 */
export async function nbaGetConditional<T>(path: string, prev?: Validators): Promise<CondResult<T>> {
  const headers: Record<string, string> = { ...(NBA_CDN_HEADERS as Record<string, string>) };
  if (prev?.etag) headers['If-None-Match'] = prev.etag;
  if (prev?.lastModified) headers['If-Modified-Since'] = prev.lastModified;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${NBA_CDN}${path}`, { signal: controller.signal, headers, cache: 'no-store' });
    const validators: Validators = {
      etag: res.headers.get('etag') ?? prev?.etag ?? null,
      lastModified: res.headers.get('last-modified') ?? prev?.lastModified ?? null,
    };
    const freshness = parseFreshness(res.headers);
    if (res.status === 304) return { status: 304, validators, freshness };
    if (!res.ok) throw new NbaHttpError(res.status, path);
    return { status: 200, body: (await res.json()) as T, validators, freshness };
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw new Error(`TIMEOUT after ${REQUEST_TIMEOUT_MS}ms: ${path}`);
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export function fetchPlayByPlayConditional(gameId: string, prev?: Validators): Promise<CondResult<NBAPlayByPlayResponse>> {
  return nbaGetConditional<NBAPlayByPlayResponse>(`/playbyplay/playbyplay_${gameId}.json`, prev);
}

export function fetchBoxscoreConditional(gameId: string, prev?: Validators): Promise<CondResult<NBABoxscoreResponse>> {
  return nbaGetConditional<NBABoxscoreResponse>(`/boxscore/boxscore_${gameId}.json`, prev);
}

async function nbaGet<T>(path: string): Promise<T> {
  const url = `${NBA_CDN}${path}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: NBA_CDN_HEADERS,
    });
    if (!res.ok) throw new NbaHttpError(res.status, path);
    return (await res.json()) as T;
  } catch (err) {
    if ((err as Error).name === 'AbortError') {
      throw new Error(`TIMEOUT after ${REQUEST_TIMEOUT_MS}ms: ${path}`);
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}
