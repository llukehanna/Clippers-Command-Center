// scripts/lib/espn-live-client.ts
// ESPN's public scoreboard + game summary, translated into the NBA CDN shapes
// the live poller consumes (NBAScoreboardResponse, NBABoxscoreResponse,
// NBAPlayByPlayResponse). The runner falls back to this when cdn.nba.com
// liveData refuses it (403 for every client since late October 2026); see
// scripts/lib/live-deps.ts. Converters are pure; the fetchers are thin.
//
// What ESPN can't give us exactly:
//   - player ids: ESPN athlete ids are mapped to NBA personIds by name
//     (PersonIdResolver); an unmatched player gets the negated ESPN id, so it
//     never collides with a real NBA id (no headshot, usual minutes unknown).
//   - on-court flags: derived from starters + substitutions in play-by-play.
//   - timeouts remaining: not in the feed; the runner counts them from
//     play-by-play (scripts/lib/live-timeouts.ts). Bonus: left unknown.
//   - injuries: ESPN's report rides on the box score teams (BoxscoreTeam.injuries).

import type {
  BoxscoreGame,
  BoxscorePlayer,
  BoxscoreTeam,
  NBABoxscoreResponse,
  NBAPlayByPlayResponse,
  NBAScoreboardResponse,
  PlayByPlayAction,
  PlayerInjury,
  PlayerStatistics,
  ScoreboardGame,
  ScoreboardTeam,
  TeamStatistics,
} from '../../src/lib/types/live';
import type { Sql } from 'postgres';
import { NBA_TEAM_IDS } from './nba-teams';

const ESPN_SITE = 'https://site.api.espn.com/apis/site/v2/sports/basketball/nba';
const REQUEST_TIMEOUT_MS = 15_000;

// ESPN abbreviation → NBA tricode, where they differ.
const ESPN_TO_NBA: Record<string, string> = { GS: 'GSW', NY: 'NYK', SA: 'SAS', NO: 'NOP', UTAH: 'UTA', WSH: 'WAS' };

/** Re-exported for existing importers; the map lives in ./nba-teams. */
export { NBA_TEAM_IDS };

export const tricodeOf = (abbr: string | undefined): string => (abbr ? ESPN_TO_NBA[abbr] ?? abbr : '');
const teamIdOf = (abbr: string | undefined): number => NBA_TEAM_IDS[tricodeOf(abbr)] ?? 0;

// ── ESPN payload shapes (only what we read) ──────────────────────────────────

interface EspnTeamRef { id?: string; abbreviation?: string; displayName?: string; name?: string; location?: string }
interface EspnStatus {
  clock?: number;
  displayClock?: string;
  period?: number;
  type?: { state?: string; completed?: boolean; shortDetail?: string; detail?: string };
}
interface EspnCompetitor {
  homeAway?: string;
  score?: string;
  team?: EspnTeamRef;
  linescores?: Array<{ value?: number; displayValue?: string }>;
  records?: Array<{ summary?: string; type?: string }>;
}
interface EspnCompetition { date?: string; status?: EspnStatus; competitors?: EspnCompetitor[] }
interface EspnEvent { id?: string; date?: string; status?: EspnStatus; competitions?: EspnCompetition[] }
export interface EspnScoreboardJson { events?: EspnEvent[] }

interface EspnAthleteLine {
  athlete?: { id?: string; displayName?: string; shortName?: string; jersey?: string; position?: { abbreviation?: string } };
  starter?: boolean;
  didNotPlay?: boolean;
  active?: boolean;
  stats?: string[];
}
export interface EspnPlay {
  id?: string;
  sequenceNumber?: string;
  type?: { id?: string; text?: string };
  text?: string;
  awayScore?: number;
  homeScore?: number;
  period?: { number?: number };
  clock?: { displayValue?: string };
  scoringPlay?: boolean;
  scoreValue?: number;
  shootingPlay?: boolean;
  team?: { id?: string };
  participants?: Array<{ athlete?: { id?: string } }>;
  /** Shot location in feet (x across the half court, y from the baseline); a large negative sentinel on free throws. */
  coordinate?: { x?: number; y?: number };
  wallclock?: string;
}
export interface EspnSummaryJson {
  header?: { id?: string; competitions?: EspnCompetition[] };
  boxscore?: {
    teams?: Array<{ team?: EspnTeamRef; statistics?: Array<{ name?: string; displayValue?: string }> }>;
    players?: Array<{ team?: EspnTeamRef; statistics?: Array<{ labels?: string[]; athletes?: EspnAthleteLine[] }> }>;
  };
  plays?: EspnPlay[];
  injuries?: Array<{ team?: EspnTeamRef; injuries?: EspnInjury[] }>;
}

interface EspnInjury {
  status?: string;
  athlete?: { id?: string; displayName?: string };
  details?: { type?: string; detail?: string; side?: string; returnDate?: string };
}

// ── Small parsers ────────────────────────────────────────────────────────────

/** "4:32" | "45.2" | "0.0" → "PT04M32.00S" (the CDN's clock format). */
export function isoClock(display: string | undefined): string {
  const m = /^\s*(?:(\d+):)?(\d+(?:\.\d+)?)\s*$/.exec(display ?? '');
  if (!m) return '';
  const total = (m[1] ? Number(m[1]) * 60 : 0) + Number(m[2]);
  const min = Math.floor(total / 60);
  const sec = total - min * 60;
  return `PT${String(min).padStart(2, '0')}M${sec.toFixed(2).padStart(5, '0')}S`;
}

function gameStatusOf(st: EspnStatus | undefined): number {
  const state = st?.type?.state;
  return state === 'post' ? 3 : state === 'in' ? 2 : 1;
}

/** "10-19" → [10, 19]. */
function madeAttempted(v: string | undefined): [number, number] {
  const m = /^(\d+)-(\d+)$/.exec(v ?? '');
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
}

const pct = (made: number, att: number) => (att > 0 ? Math.round((made / att) * 1000) / 1000 : 0);
const num = (v: string | undefined) => {
  const n = Number(String(v ?? '').replace(/^\+/, ''));
  return Number.isFinite(n) ? n : 0;
};

/** Normalized for matching ESPN names to ours: no accents, punctuation or suffixes. */
export function normalizeName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[.'’-]/g, ' ')
    .replace(/\b(jr|sr|ii|iii|iv)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** ESPN athlete → NBA personId. Unmatched players get -espnId (never a real NBA id). */
export type PersonIdResolver = (espnId: string, displayName: string) => number;

export function nameResolver(byName: Map<string, number>): PersonIdResolver {
  return (espnId, displayName) => byName.get(normalizeName(displayName)) ?? -Number(espnId || 0);
}

/**
 * The players table's names as one text value, a line per player,
 * "<nba_person_id>\t<display_name>", ordered so active, recently updated rows
 * win a (rare) name collision. One aggregated row instead of ~4,000 rows:
 * decoding that many rows cost the Workers poller ~30 ms of CPU.
 */
export async function loadPlayerNames(sql: Sql): Promise<string> {
  const [row] = await sql<{ names: string | null }[]>`
    SELECT string_agg(nba_person_id::text || E'\t' || translate(display_name, E'\t\n\r', '   '), E'\n' ORDER BY is_active, updated_at) AS names
    FROM players
    WHERE nba_person_id IS NOT NULL
  `;
  return row?.names ?? '';
}

/**
 * The players-by-name index behind a resolver, built a slice of lines per
 * step(n) so no single call normalizes all ~4,000 names (the Workers poller's
 * 10 ms CPU budget). resolver() finishes whatever is left. Later lines win.
 */
export function nameIndex(names: string) {
  const byName = new Map<string, number>();
  let pos = 0;
  const step = (n: number): boolean => {
    for (let k = 0; k < n && pos < names.length; k++) {
      let end = names.indexOf('\n', pos);
      if (end < 0) end = names.length;
      const tab = names.indexOf('\t', pos);
      if (tab > pos && tab < end) byName.set(normalizeName(names.slice(tab + 1, end)), Number(names.slice(pos, tab)));
      pos = end + 1;
    }
    return pos >= names.length;
  };
  return { step, resolver: (): PersonIdResolver => (step(Infinity), nameResolver(byName)) };
}

/** ESPN athlete → NBA personId by name, from the players table. */
export async function loadPersonIdResolver(sql: Sql): Promise<PersonIdResolver> {
  return nameIndex(await loadPlayerNames(sql)).resolver();
}

// ── Scoreboard ───────────────────────────────────────────────────────────────

function scoreboardTeam(c: EspnCompetitor): ScoreboardTeam {
  const [wins, losses] = (c.records?.[0]?.summary ?? '').split('-').map(Number);
  return {
    teamId: teamIdOf(c.team?.abbreviation),
    teamName: c.team?.name ?? '',
    teamCity: c.team?.location ?? '',
    teamTricode: tricodeOf(c.team?.abbreviation),
    wins: Number.isFinite(wins) ? wins : 0,
    losses: Number.isFinite(losses) ? losses : 0,
    score: num(c.score),
    periods: (c.linescores ?? []).map((l, i) => ({
      period: i + 1,
      periodType: i < 4 ? 'REGULAR' : 'OVERTIME',
      score: l.value ?? num(l.displayValue),
    })),
    // Not in ESPN's feed; the lineups panel treats these as unknown.
    timeoutsRemaining: undefined as unknown as number,
    inBonus: '',
  };
}

export interface EspnMatch {
  /** ESPN event id of our game, for the summary endpoint. */
  espnEventId: string;
}

/**
 * ESPN scoreboard → CDN scoreboard. Our game (matched by home/away tricodes)
 * carries `nbaGameId` so matchScoreboardGame finds it; other games keep an
 * ESPN-prefixed id (they're only shown in the ticker).
 */
export function toScoreboard(
  json: EspnScoreboardJson,
  ours: { nbaGameId: string; homeTricode: string; awayTricode: string }
): { scoreboard: NBAScoreboardResponse; match: EspnMatch | null } {
  let match: EspnMatch | null = null;
  const games: ScoreboardGame[] = [];
  for (const e of json.events ?? []) {
    const comp = e.competitions?.[0];
    const home = comp?.competitors?.find((c) => c.homeAway === 'home');
    const away = comp?.competitors?.find((c) => c.homeAway === 'away');
    if (!comp || !home || !away) continue;
    const st = comp.status ?? e.status;
    // Postponed/cancelled games read as post without completed.
    if (st?.type?.state === 'post' && !st.type.completed) continue;
    const homeTeam = scoreboardTeam(home);
    const awayTeam = scoreboardTeam(away);
    const isOurs = homeTeam.teamTricode === ours.homeTricode && awayTeam.teamTricode === ours.awayTricode;
    if (isOurs) match = { espnEventId: String(e.id) };
    const status = gameStatusOf(st);
    games.push({
      gameId: isOurs ? ours.nbaGameId.padStart(10, '0') : `espn${e.id}`,
      gameCode: '',
      gameStatus: status,
      gameStatusText: st?.type?.shortDetail ?? '',
      period: st?.period ?? 0,
      gameClock: status === 2 ? isoClock(st?.displayClock) : '',
      gameTimeUTC: comp.date ?? e.date ?? '',
      homeTeam,
      awayTeam,
    });
  }
  const scoreboard: NBAScoreboardResponse = {
    meta: { version: 1, code: 200, request: 'espn', time: new Date().toISOString() },
    scoreboard: { gameDate: '', leagueId: '00', leagueName: 'NBA', games },
  };
  return { scoreboard, match };
}

// ── Play-by-play ─────────────────────────────────────────────────────────────

/** ESPN play type → CDN actionType/subType/shotResult. */
function classify(p: EspnPlay): { actionType: string; subType: string; shotResult?: string } {
  const t = (p.type?.text ?? '').toLowerCase();
  const desc = (p.text ?? '').toLowerCase();
  if (t === 'end period') return { actionType: 'period', subType: 'end' };
  if (t === 'end game') return { actionType: 'game', subType: 'end' };
  if (t.includes('timeout')) return { actionType: 'timeout', subType: t.includes('official') ? 'official' : 'full' };
  if (t.includes('jumpball') || t.includes('jump ball')) return { actionType: 'jumpball', subType: '' };
  if (t.includes('challenge') || t.includes('review')) return { actionType: 'instantreplay', subType: '' };
  if (p.shootingPlay) {
    const shotResult = p.scoringPlay ? 'Made' : 'Missed';
    if (t.startsWith('free throw')) return { actionType: 'freethrow', subType: t.replace('free throw - ', ''), shotResult };
    const three = (p.scoreValue ?? 0) === 3 || desc.includes('three point') || desc.includes('3-pt');
    return { actionType: three ? '3pt' : '2pt', subType: t, shotResult };
  }
  if (t.includes('rebound')) return { actionType: 'rebound', subType: t.includes('offensive') ? 'offensive' : 'defensive' };
  if (t.includes('turnover') || t === 'traveling' || t.includes('violation')) return { actionType: 'turnover', subType: t };
  if (t.includes('foul')) return { actionType: 'foul', subType: t };
  return { actionType: t.replace(/\s+/g, ''), subType: '' };
}

export function toActions(json: EspnSummaryJson, resolve: PersonIdResolver, names: Map<string, string>): PlayByPlayAction[] {
  return actionsConverter()(json, resolve, names);
}

/**
 * toActions that remembers each play's actions by play object: the live
 * poller's parser hands back the same objects for plays ESPN didn't change,
 * so a changed summary only converts its new plays. A play whose players
 * didn't all resolve is converted again next time (its names may appear).
 */
export function actionsConverter() {
  let teamsKey = '';
  let cache = new WeakMap<EspnPlay, PlayByPlayAction[]>();
  return (json: EspnSummaryJson, resolve: PersonIdResolver, names: Map<string, string>): PlayByPlayAction[] => {
    const comp = json.header?.competitions?.[0];
    const byEspnTeam = new Map<string, string>();
    for (const c of comp?.competitors ?? []) if (c.team?.id) byEspnTeam.set(c.team.id, tricodeOf(c.team.abbreviation));
    const key = [...byEspnTeam].join();
    if (key !== teamsKey) {
      teamsKey = key;
      cache = new WeakMap();
    }
    let unresolved = false;
    const person = (id: string | undefined) => {
      if (!id) return 0;
      const n = resolve(id, names.get(id) ?? '');
      if (n < 0) unresolved = true;
      return n;
    };
    const out: PlayByPlayAction[] = [];
    for (const p of json.plays ?? []) {
      let actions = cache.get(p);
      if (!actions) {
        unresolved = false;
        actions = playActions(p, byEspnTeam, person);
        if (!unresolved) cache.set(p, actions);
      }
      for (const a of actions) out.push(a);
    }
    return out;
  };
}

function playActions(p: EspnPlay, byEspnTeam: Map<string, string>, person: (id: string | undefined) => number): PlayByPlayAction[] {
  const seq = Number(p.sequenceNumber ?? 0);
  const tri = p.team?.id ? byEspnTeam.get(p.team.id) ?? '' : '';
  const base = {
    clock: isoClock(p.clock?.displayValue),
    period: p.period?.number ?? 0,
    teamId: NBA_TEAM_IDS[tri] ?? 0,
    teamTricode: tri,
    qualifiers: [] as string[],
    description: p.text ?? '',
    scoreHome: String(p.homeScore ?? ''),
    scoreAway: String(p.awayScore ?? ''),
    pointsTotal: 0,
    timeActual: p.wallclock,
  };
  // The CDN logs a substitution as two actions (in, out); ESPN as one with
  // participants [entering, leaving]. actionNumbers stay unique and ordered.
  if ((p.type?.text ?? '').toLowerCase() === 'substitution') {
    const [entering, leaving] = p.participants ?? [];
    return [
      { ...base, actionNumber: seq * 2, actionType: 'substitution', subType: 'out', personId: person(leaving?.athlete?.id) },
      { ...base, actionNumber: seq * 2 + 1, actionType: 'substitution', subType: 'in', personId: person(entering?.athlete?.id) },
    ];
  }
  const c = classify(p);
  return [{
    ...base,
    actionNumber: seq * 2,
    actionType: c.actionType,
    subType: c.subType,
    shotResult: c.shotResult,
    personId: person(p.participants?.[0]?.athlete?.id),
  }];
}

// ── Injuries ─────────────────────────────────────────────────────────────────

// Body parts that stay capitalized mid-phrase.
const PROPER_PARTS = new Set(['achilles']);

/** ESPN injury details → "Right knee inflammation" ('' when ESPN gives nothing). */
export function injuryLabel(d: EspnInjury['details']): string {
  const side = d?.side && !/not specified/i.test(d.side) ? d.side.trim() : '';
  const rawType = d?.type?.trim() ?? '';
  const type = rawType && !PROPER_PARTS.has(rawType.toLowerCase()) ? rawType.toLowerCase() : rawType;
  const detail = d?.detail && !/not specified/i.test(d.detail) ? d.detail.trim().toLowerCase() : '';
  const label = [side, type, detail].filter(Boolean).join(' ');
  return label ? label[0].toUpperCase() + label.slice(1) : '';
}

/** A team's injury report from the summary, players resolved to NBA personIds. */
export function toInjuries(json: EspnSummaryJson, tricode: string, resolve: PersonIdResolver): PlayerInjury[] {
  const block = json.injuries?.find((t) => tricodeOf(t.team?.abbreviation) === tricode);
  return (block?.injuries ?? [])
    .filter((i) => i.athlete?.displayName)
    .map((i) => ({
      personId: resolve(i.athlete?.id ?? '', i.athlete?.displayName ?? ''),
      name: i.athlete!.displayName!,
      status: i.status?.trim() || 'Out',
      injury: injuryLabel(i.details),
      returnDate: /^\d{4}-\d{2}-\d{2}$/.test(i.details?.returnDate ?? '') ? i.details!.returnDate! : null,
    }));
}

// ── Box score ────────────────────────────────────────────────────────────────

const ZERO_TEAM_STATS: TeamStatistics = {
  assists: 0, blocks: 0, fieldGoalsAttempted: 0, fieldGoalsMade: 0, fieldGoalsPercentage: 0,
  foulsPersonal: 0, freeThrowsAttempted: 0, freeThrowsMade: 0, freeThrowsPercentage: 0, points: 0,
  reboundsDefensive: 0, reboundsOffensive: 0, reboundsTotal: 0, steals: 0,
  threePointersAttempted: 0, threePointersMade: 0, threePointersPercentage: 0, turnovers: 0,
};

function playerStats(labels: string[], stats: string[]): PlayerStatistics {
  const at = (l: string) => stats[labels.indexOf(l)];
  const [fgm, fga] = madeAttempted(at('FG'));
  const [tpm, tpa] = madeAttempted(at('3PT'));
  const [ftm, fta] = madeAttempted(at('FT'));
  const min = num(at('MIN'));
  const pm = num(at('+/-'));
  return {
    assists: num(at('AST')),
    blocks: num(at('BLK')),
    fieldGoalsAttempted: fga,
    fieldGoalsMade: fgm,
    fieldGoalsPercentage: pct(fgm, fga),
    foulsPersonal: num(at('PF')),
    freeThrowsAttempted: fta,
    freeThrowsMade: ftm,
    freeThrowsPercentage: pct(ftm, fta),
    minutes: `PT${String(min).padStart(2, '0')}M00.00S`,
    minutesCalculated: `PT${min}M`,
    plus: Math.max(0, pm),
    minus: Math.max(0, -pm),
    plusMinusPoints: pm,
    points: num(at('PTS')),
    reboundsDefensive: num(at('DREB')),
    reboundsOffensive: num(at('OREB')),
    reboundsTotal: num(at('REB')),
    steals: num(at('STL')),
    threePointersAttempted: tpa,
    threePointersMade: tpm,
    threePointersPercentage: pct(tpm, tpa),
    turnovers: num(at('TO')),
  };
}

function teamStats(players: BoxscorePlayer[], espn: Array<{ name?: string; displayValue?: string }> | undefined, score: number): TeamStatistics {
  // Sum the players (exact for everything we show), then prefer ESPN's team
  // totals where it has them (they include team rebounds/turnovers).
  const s: TeamStatistics = { ...ZERO_TEAM_STATS };
  for (const p of players) {
    const ps = p.statistics;
    s.assists += ps.assists; s.blocks += ps.blocks; s.steals += ps.steals; s.turnovers += ps.turnovers;
    s.fieldGoalsMade += ps.fieldGoalsMade; s.fieldGoalsAttempted += ps.fieldGoalsAttempted;
    s.threePointersMade += ps.threePointersMade; s.threePointersAttempted += ps.threePointersAttempted;
    s.freeThrowsMade += ps.freeThrowsMade; s.freeThrowsAttempted += ps.freeThrowsAttempted;
    s.reboundsOffensive += ps.reboundsOffensive; s.reboundsDefensive += ps.reboundsDefensive; s.reboundsTotal += ps.reboundsTotal;
    s.foulsPersonal += ps.foulsPersonal;
  }
  const by = new Map((espn ?? []).map((x) => [x.name ?? '', x.displayValue]));
  if (by.has('totalRebounds')) s.reboundsTotal = num(by.get('totalRebounds'));
  if (by.has('offensiveRebounds')) s.reboundsOffensive = num(by.get('offensiveRebounds'));
  if (by.has('defensiveRebounds')) s.reboundsDefensive = num(by.get('defensiveRebounds'));
  if (by.has('totalTurnovers')) s.turnovers = num(by.get('totalTurnovers'));
  s.points = score;
  s.fieldGoalsPercentage = pct(s.fieldGoalsMade, s.fieldGoalsAttempted);
  s.threePointersPercentage = pct(s.threePointersMade, s.threePointersAttempted);
  s.freeThrowsPercentage = pct(s.freeThrowsMade, s.freeThrowsAttempted);
  return s;
}

/** Who is on the floor now: starters, then every substitution in order. */
function onCourt(teamId: number, starters: number[], actions: PlayByPlayAction[]): Set<number> {
  const on = new Set(starters);
  for (const a of actions) {
    if (a.actionType !== 'substitution' || a.teamId !== teamId || !a.personId) continue;
    if (a.subType === 'in') on.add(a.personId);
    else on.delete(a.personId);
  }
  return on;
}

export function toBoxscore(json: EspnSummaryJson, nbaGameId: string, resolve: PersonIdResolver, actions: PlayByPlayAction[]): BoxscoreGame | null {
  const comp = json.header?.competitions?.[0];
  const st = comp?.status;
  const status = gameStatusOf(st);
  const teams = new Map<string, BoxscoreTeam>();

  for (const c of comp?.competitors ?? []) {
    const tri = tricodeOf(c.team?.abbreviation);
    const teamId = NBA_TEAM_IDS[tri] ?? 0;
    const block = json.boxscore?.players?.find((p) => tricodeOf(p.team?.abbreviation) === tri)?.statistics?.[0];
    const labels = block?.labels ?? [];
    const lines = block?.athletes ?? [];
    const starters = lines.filter((l) => l.starter).map((l) => resolve(l.athlete?.id ?? '', l.athlete?.displayName ?? ''));
    const on = status >= 2 ? onCourt(teamId, starters, actions) : new Set<number>();
    const players: BoxscorePlayer[] = lines.map((l, i) => {
      const personId = resolve(l.athlete?.id ?? '', l.athlete?.displayName ?? '');
      const name = l.athlete?.displayName ?? '';
      const played = !l.didNotPlay && (l.stats?.length ?? 0) > 0;
      return {
        status: l.active === false && !played ? 'INACTIVE' : 'ACTIVE',
        order: i + 1,
        personId,
        jerseyNum: l.athlete?.jersey ?? '',
        name,
        nameI: l.athlete?.shortName ?? name,
        position: l.athlete?.position?.abbreviation ?? '',
        starter: l.starter ? '1' : '0',
        oncourt: on.has(personId) ? '1' : '0',
        played: played ? '1' : '0',
        statistics: playerStats(labels, played ? l.stats ?? [] : []),
      };
    });
    const score = num(c.score);
    const team: BoxscoreTeam = {
      teamId,
      teamName: c.team?.name ?? '',
      teamCity: c.team?.location ?? '',
      teamTricode: tri,
      score,
      periods: (c.linescores ?? []).map((l, i) => ({
        period: i + 1,
        periodType: i < 4 ? 'REGULAR' : 'OVERTIME',
        score: l.value ?? num(l.displayValue),
      })),
      statistics: teamStats(
        players.filter((p) => p.played === '1'),
        json.boxscore?.teams?.find((t) => tricodeOf(t.team?.abbreviation) === tri)?.statistics,
        score
      ),
      players,
      injuries: toInjuries(json, tri, resolve),
    };
    teams.set(c.homeAway ?? '', team);
  }
  const homeTeam = teams.get('home');
  const awayTeam = teams.get('away');
  if (!homeTeam || !awayTeam) return null;
  // The summary header can omit period/clock (it does once final): fall back
  // to the newest play, then the line score.
  const last = actions.at(-1);
  const period = st?.period ?? last?.period ?? homeTeam.periods.length;
  const clock = st?.displayClock !== undefined ? isoClock(st.displayClock) : last?.clock ?? '';
  return {
    gameId: nbaGameId.padStart(10, '0'),
    gameStatus: status,
    gameStatusText: st?.type?.shortDetail ?? '',
    period,
    gameClock: status === 2 ? clock : '',
    gameTimeUTC: comp?.date ?? '',
    regulationPeriods: 4,
    homeTeam,
    awayTeam,
  };
}

/** ESPN athlete id → display name, from the summary's box score (plays only carry ids). */
export function athleteNames(json: EspnSummaryJson): Map<string, string> {
  const names = new Map<string, string>();
  for (const t of json.boxscore?.players ?? []) {
    for (const l of t.statistics?.[0]?.athletes ?? []) {
      if (l.athlete?.id) names.set(l.athlete.id, l.athlete.displayName ?? '');
    }
  }
  return names;
}

export function toPbpResponse(nbaGameId: string, actions: PlayByPlayAction[]): NBAPlayByPlayResponse {
  return {
    meta: { version: 1, code: 200, request: 'espn', time: new Date().toISOString() },
    game: { gameId: nbaGameId.padStart(10, '0'), actions },
  } as NBAPlayByPlayResponse;
}

export function toBoxResponse(game: BoxscoreGame): NBABoxscoreResponse {
  return { meta: { version: 1, code: 200, request: 'espn', time: new Date().toISOString() }, game };
}

// ── Fetch ────────────────────────────────────────────────────────────────────

async function espnText(url: string): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: { Accept: 'application/json' }, signal: controller.signal });
    if (!res.ok) throw new Error(`ESPN ${res.status}: ${new URL(url).pathname}`);
    return await res.text();
  } finally {
    clearTimeout(timeout);
  }
}

export type EspnGet = <T>(url: string) => Promise<T>;

async function espnGet<T>(url: string): Promise<T> {
  return JSON.parse(await espnText(url)) as T;
}

/**
 * An EspnGet that returns the previous parsed object (the same reference)
 * when a URL's body is byte-for-byte unchanged. ESPN's CDN caches for ~9 s, so
 * most 3 s live polls see the same bytes; the live poller then skips the
 * parse and, seeing identical inputs, the state rebuild (live-poller.ts).
 * A changed body is parsed with playsReusingParser.
 *
 * fetchAhead(url) only fetches: it resolves true and holds the body when it
 * changed, and the next get(url) parses the held body without fetching.
 * parseAhead(url) does the first half of that parse. The Workers poller uses
 * them to spread a changed body over invocations.
 */
export type MemoEspnGet = EspnGet & { fetchAhead(url: string): Promise<boolean>; parseAhead(url: string): boolean };

export function memoEspnGet(): MemoEspnGet {
  const last = new Map<string, { text: string; value: unknown }>();
  const parsers = new Map<string, SummaryParser>();
  const held = new Map<string, string>();
  const begun = new Map<string, string>();
  const parserFor = (url: string) => {
    let p = parsers.get(url);
    if (!p) parsers.set(url, (p = playsReusingParser()));
    return p;
  };
  const get = async <T>(url: string): Promise<T> => {
    const text = held.get(url) ?? (await espnText(url));
    held.delete(url);
    const started = begun.get(url) === text;
    begun.delete(url);
    const prev = last.get(url);
    if (prev && prev.text === text) return prev.value as T;
    const value = started ? parserFor(url).finish() : parserFor(url)(text);
    last.set(url, { text, value });
    return value as T;
  };
  return Object.assign(get, {
    async fetchAhead(url: string): Promise<boolean> {
      const text = await espnText(url);
      if (last.get(url)?.text === text) return false;
      held.set(url, text);
      begun.delete(url);
      return true;
    },
    parseAhead(url: string): boolean {
      const text = held.get(url);
      if (text === undefined || begun.has(url)) return false;
      parserFor(url).begin(text);
      begun.set(url, text);
      return true;
    },
  });
}

/**
 * Length of the common prefix of a[aFrom, aFrom + len) and b from bFrom.
 * Compares in chunks (one pass over the prefix, in native code), then
 * binary-searches the chunk that differs.
 */
function commonPrefix(a: string, aFrom: number, len: number, b: string, bFrom: number): number {
  const CHUNK = 4096;
  const same = (at: number, n: number) => b.startsWith(a.slice(aFrom + at, aFrom + at + n), bFrom + at);
  for (let k = 0; k < len; k += CHUNK) {
    const n = Math.min(CHUNK, len - k);
    if (same(k, n)) continue;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (same(k, mid)) lo = mid;
      else hi = mid - 1;
    }
    return k + lo;
  }
  return len;
}

const PLAYS_KEY = ',"plays":[';
const PLAY_START = '{"id":"';
const PLAY_BOUND = '},{"id":"';

/**
 * Index of the ']' that closes the plays array: the first '}],"<key>":' at or
 * after from whose key is one of the document's other top-level keys (ESPN
 * doesn't keep their order stable). -1 when there is none.
 */
function playsEnd(text: string, from: number, keys: ReadonlySet<string>): number {
  for (let i = text.indexOf('}],"', from); i >= 0; i = text.indexOf('}],"', i + 1)) {
    const q = text.indexOf('"', i + 4);
    if (q >= 0 && text[q + 1] === ':' && keys.has(text.slice(i + 4, q))) return i + 1;
  }
  return -1;
}

/**
 * JSON.parse for a stream of ESPN summary bodies that reuses the plays parsed
 * from the previous body. Plays are most of a live summary; ESPN appends new
 * ones and rewrites only recent ones, so only the plays from the first changed
 * one onward are parsed again (plus the rest of the document). The result
 * equals JSON.parse(text) apart from key order (plays comes last). Anything
 * unexpected falls back to a full parse; bodies with no plays always do.
 * begin(text) and finish() split the work in two (the sections before plays,
 * then plays and the sections after them) for the Workers poller.
 */
export type SummaryParser = ((text: string) => unknown) & { begin(text: string): boolean; finish(): unknown };

export function playsReusingParser(): SummaryParser {
  let st: {
    text: string;
    bodyStart: number; // first char of the plays array's contents
    bodyEnd: number; // its closing ']'
    keys: Set<string>; // the other top-level keys
    plays: unknown[];
    bounds: number[]; // positions of each PLAY_BOUND in the plays array
  } | null = null;

  function remember(text: string, value: Record<string, unknown>): void {
    st = null;
    const plays = value.plays;
    if (!Array.isArray(plays) || plays.length === 0) return;
    const s = text.indexOf(PLAYS_KEY + PLAY_START);
    if (s < 0) return;
    const bodyStart = s + PLAYS_KEY.length;
    const keys = new Set(Object.keys(value));
    keys.delete('plays');
    const end = playsEnd(text, bodyStart, keys);
    if (end < 0) return;
    const bounds: number[] = [];
    for (let i = text.indexOf(PLAY_BOUND, bodyStart); i >= 0 && i < end; i = text.indexOf(PLAY_BOUND, i + 1)) bounds.push(i);
    if (bounds.length !== plays.length - 1) return; // the pattern shows up inside a play: don't trust it
    st = { text, bodyStart, bodyEnd: end, keys, plays, bounds };
  }

  function full(text: string): unknown {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) remember(text, value as Record<string, unknown>);
    else st = null;
    return value;
  }

  type Half = { text: string; s: number; end: number; keep: number; fresh: unknown[]; pre: Record<string, unknown> };

  /** The first half of an incremental parse: changed plays and the sections before plays. Undefined: parse in full. */
  function firstHalf(text: string): Half | undefined {
    const prev = st!;
    const s = text.indexOf(PLAYS_KEY + PLAY_START);
    if (s < 0) return undefined;
    const bodyStart = s + PLAYS_KEY.length;
    const prevLen = prev.bodyEnd - prev.bodyStart;
    const k = commonPrefix(prev.text, prev.bodyStart, prevLen, text, bodyStart);
    // Keep the plays that end inside the common prefix.
    let keep: number;
    let tail: number; // where the reparsed part starts in text: ',' before a play, or the closing ']'
    if (k === prevLen) {
      keep = prev.plays.length;
      tail = bodyStart + prevLen;
    } else {
      let j = -1;
      for (let lo = 0, hi = prev.bounds.length - 1; lo <= hi;) {
        const mid = (lo + hi) >> 1;
        if (prev.bounds[mid] - prev.bodyStart + 1 <= k) {
          j = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      if (j < 0) return undefined;
      keep = j + 1;
      tail = bodyStart + (prev.bounds[j] - prev.bodyStart) + 1;
    }
    let fresh: unknown[];
    let end: number;
    if (text[tail] === ']') {
      fresh = [];
      end = tail;
    } else {
      if (text[tail] !== ',') return undefined;
      end = playsEnd(text, tail, prev.keys);
      if (end < 0) return undefined;
      fresh = JSON.parse(`[${text.slice(tail + 1, end)}]`) as unknown[];
    }
    const pre = asObject(JSON.parse(text.slice(0, s) + '}'));
    if (!pre) return undefined;
    return { text, s, end, keep, fresh, pre };
  }

  /** The second half: the sections after plays, then the whole value. Undefined: parse in full. */
  function secondHalf(h: Half): Record<string, unknown> | undefined {
    const prev = st!;
    const post = h.text[h.end + 1] === '}' ? {} : asObject(JSON.parse('{' + h.text.slice(h.end + 2)));
    if (!post) return undefined;
    for (const key in post) if (key in h.pre) return undefined;
    const obj = Object.assign(h.pre, post);
    obj.plays = h.keep === prev.plays.length ? prev.plays.concat(h.fresh) : prev.plays.slice(0, h.keep).concat(h.fresh);
    remember(h.text, obj);
    return obj;
  }

  let pending: { half: Half } | { text: string; value: unknown } | null = null;

  const parser = (text: string): unknown => {
    parser.begin(text);
    return parser.finish();
  };
  /** Does the first half of parsing text; true when finish() has a second half left. */
  parser.begin = (text: string): boolean => {
    pending = null;
    if (st) {
      try {
        const half = firstHalf(text);
        if (half) {
          pending = { half };
          return true;
        }
      } catch {
        // parse in full
      }
    }
    pending = { text, value: full(text) };
    return false;
  };
  /** Finishes the text given to begin() and returns its value. */
  parser.finish = (): unknown => {
    const p = pending;
    pending = null;
    if (!p) throw new Error('finish() without begin()');
    if ('value' in p) return p.value;
    try {
      const value = secondHalf(p.half);
      if (value) return value;
    } catch {
      // parse in full
    }
    return full(p.half.text);
  };
  return parser;
}

function asObject(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) && !('plays' in v) ? (v as Record<string, unknown>) : null;
}

/** gameDate is the game's US Eastern date, "YYYY-MM-DD". */
export function fetchEspnScoreboard(gameDate: string, get: EspnGet = espnGet): Promise<EspnScoreboardJson> {
  return get(`${ESPN_SITE}/scoreboard?dates=${gameDate.replaceAll('-', '')}`);
}

export const espnSummaryUrl = (eventId: string) => `${ESPN_SITE}/summary?event=${encodeURIComponent(eventId)}`;

export function fetchEspnSummary(eventId: string, get: EspnGet = espnGet): Promise<EspnSummaryJson> {
  return get(espnSummaryUrl(eventId));
}
