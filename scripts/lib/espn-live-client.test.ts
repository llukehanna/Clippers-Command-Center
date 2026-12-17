import { describe, it, expect, vi } from 'vitest';
import summary from './__fixtures__/espn-summary-401909920.json';
import scoreboard from './__fixtures__/espn-scoreboard-20261102.json';
import {
  actionsConverter,
  athleteNames,
  injuryLabel,
  isoClock,
  memoEspnGet,
  nameIndex,
  nameResolver,
  normalizeName,
  playsReusingParser,
  toActions,
  toBoxscore,
  toInjuries,
  toScoreboard,
  type EspnSummaryJson,
} from './espn-live-client';
import { fallbackFeeds } from './live-deps';
import { fetchBoxscoreConditional, fetchPlayByPlayConditional, fetchScoreboard, NbaHttpError } from './nba-live-client';
import { LAC_TEAM_ID, matchScoreboardGame } from './poll-live-logic';

// TOR 125 @ LAC 118, 2026-11-02 (ESPN 401909920, NBA 0022600171), trimmed.
const NBA_ID = '22600171';
const json = summary as EspnSummaryJson;
const resolve = nameResolver(new Map([
  [normalizeName('Kris Dunn'), 1627739],
  [normalizeName('Brook Lopez'), 201572],
]));

describe('isoClock', () => {
  it('converts ESPN display clocks to the CDN format', () => {
    expect(isoClock('4:32')).toBe('PT04M32.00S');
    expect(isoClock('12:00')).toBe('PT12M00.00S');
    expect(isoClock('45.2')).toBe('PT00M45.20S');
    expect(isoClock('0.0')).toBe('PT00M00.00S');
    expect(isoClock('')).toBe('');
  });
});

describe('normalizeName', () => {
  it('ignores accents, punctuation and suffixes', () => {
    expect(normalizeName('Nikola Jokić')).toBe('nikola jokic');
    expect(normalizeName('Jaren Jackson Jr.')).toBe('jaren jackson');
    expect(normalizeName("De'Aaron Fox")).toBe('de aaron fox');
  });
});

describe('toScoreboard', () => {
  it('gives our game the NBA id and maps ESPN abbreviations to tricodes', () => {
    const { scoreboard: sb, match } = toScoreboard(scoreboard, { nbaGameId: NBA_ID, homeTricode: 'LAC', awayTricode: 'TOR' });
    expect(match).toEqual({ espnEventId: '401909920' });
    const ours = matchScoreboardGame(sb.scoreboard.games, NBA_ID)!;
    expect(ours.gameId).toBe('0022600171');
    expect(ours.gameStatus).toBe(3);
    expect(ours.homeTeam).toMatchObject({ teamId: LAC_TEAM_ID, teamTricode: 'LAC', score: 118, wins: 1, losses: 6 });
    expect(ours.homeTeam.periods.map((p) => p.score)).toEqual([33, 30, 28, 27]);
    const other = sb.scoreboard.games.find((g) => g !== ours)!;
    expect(other.homeTeam.teamTricode).toBe('NYK');
    expect(Number(other.gameId)).toBeNaN(); // never matches an NBA id
  });

  it('reports no match when our game is not on the date', () => {
    expect(toScoreboard(scoreboard, { nbaGameId: NBA_ID, homeTricode: 'LAC', awayTricode: 'DEN' }).match).toBeNull();
  });
});

describe('toActions', () => {
  const actions = toActions(json, resolve, athleteNames(json));

  it('splits a substitution into out + in with unique, ordered action numbers', () => {
    const subs = actions.filter((a) => a.actionType === 'substitution');
    // Strus isn't in the trimmed box score, so his name (and NBA id) is unknown.
    expect(subs.map((a) => [a.subType, a.personId])).toEqual([['out', 1627739], ['in', -4065778]]);
    const nums = actions.map((a) => a.actionNumber);
    expect(new Set(nums).size).toBe(nums.length);
    expect([...nums].sort((x, y) => x - y)).toEqual(nums);
  });

  it('classifies shots, timeouts and period/game ends like the CDN', () => {
    const three = actions.find((a) => a.description.includes('three point'))!;
    expect(three).toMatchObject({ actionType: '3pt', shotResult: 'Made', teamTricode: 'LAC', teamId: LAC_TEAM_ID });
    expect(actions.find((a) => a.description.includes('free throw 1 of 2'))).toMatchObject({ actionType: 'freethrow', shotResult: 'Made' });
    expect(actions.find((a) => a.description.includes('timeout'))).toMatchObject({ actionType: 'timeout', teamId: LAC_TEAM_ID });
    expect(actions.filter((a) => a.actionType === 'period' && a.subType === 'end')).toHaveLength(4);
    expect(actions.at(-1)).toMatchObject({ actionType: 'game', subType: 'end', scoreHome: '118', scoreAway: '125' });
    expect(actions.at(-1)!.timeActual).toBe('2026-11-03T05:56:50Z');
  });

  it('gives an unmatched player a negative id', () => {
    const shooter = actions.find((a) => a.description.includes('three point'))!;
    expect(shooter.personId).toBeLessThan(0); // Kobe Sanders isn't in this test's name map
  });
});

describe('toBoxscore', () => {
  const actions = toActions(json, resolve, athleteNames(json));
  const box = toBoxscore(json, NBA_ID, resolve, actions)!;

  it('builds both teams with header fields from the final summary', () => {
    expect(box.gameId).toBe('0022600171');
    expect(box.gameStatus).toBe(3);
    expect(box.period).toBe(4); // header omits it once final; from play-by-play
    expect(box.homeTeam).toMatchObject({ teamTricode: 'LAC', teamId: LAC_TEAM_ID, score: 118 });
    expect(box.awayTeam).toMatchObject({ teamTricode: 'TOR', score: 125 });
  });

  it('maps ESPN stat lines onto CDN player statistics', () => {
    const dunn = box.homeTeam.players.find((p) => p.name === 'Kris Dunn')!;
    expect(dunn).toMatchObject({ personId: 1627739, starter: '1', played: '1' });
    expect(dunn.statistics).toMatchObject({
      points: 12, fieldGoalsMade: 4, fieldGoalsAttempted: 11, threePointersMade: 1, freeThrowsMade: 3,
      reboundsTotal: 4, assists: 1, plusMinusPoints: -1, minus: 1, plus: 0, minutes: 'PT30M00.00S',
    });
    expect(box.homeTeam.statistics.reboundsTotal).toBe(38); // ESPN team total
  });
});

describe('injuries', () => {
  it('labels an injury from its side, body part and detail', () => {
    expect(injuryLabel({ type: 'Knee', detail: 'Inflammation', side: 'Right' })).toBe('Right knee inflammation');
    expect(injuryLabel({ type: 'Achilles', detail: 'Surgery', side: 'Right' })).toBe('Right Achilles surgery');
    expect(injuryLabel({ type: 'Illness', detail: 'Not Specified', side: 'Not Specified' })).toBe('Illness');
    expect(injuryLabel(undefined)).toBe('');
  });

  it("reads a team's report, resolving players to NBA ids", () => {
    const withReport: EspnSummaryJson = {
      ...json,
      injuries: [
        { team: { abbreviation: 'UTAH' }, injuries: [] },
        {
          team: { abbreviation: 'LAC' },
          injuries: [
            { status: 'Out', athlete: { id: '3102530', displayName: 'Brook Lopez' }, details: { type: 'Foot', detail: 'Strain', side: 'Right', returnDate: '2026-11-20' } },
            { status: 'Day-To-Day', athlete: { id: '42', displayName: 'Unknown Rookie' }, details: {} },
          ],
        },
      ],
    };
    expect(toInjuries(withReport, 'LAC', resolve)).toEqual([
      { personId: 201572, name: 'Brook Lopez', status: 'Out', injury: 'Right foot strain', returnDate: '2026-11-20' },
      { personId: -42, name: 'Unknown Rookie', status: 'Day-To-Day', injury: '', returnDate: null },
    ]);
    expect(toInjuries(withReport, 'UTA', resolve)).toEqual([]);
    expect(toInjuries(json, 'LAC', resolve)).toEqual([]);
  });
});

describe('fallbackFeeds', () => {
  const feeds = (tag: string) => ({
    fetchScoreboard: vi.fn(async () => tag as never),
    fetchPbp: vi.fn(async () => tag as never),
    fetchBox: vi.fn(async () => tag as never),
  });

  // The real fetchers, not mocks: on Nov 4 the fallback never fired because
  // the scoreboard fetcher threw a plain Error while every test here mocked
  // the NbaHttpError the fallback expects.
  it('switches when the real NBA fetchers get a 403 response', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('Access Denied', { status: 403 })));
    try {
      const espn = feeds('espn');
      const real = { fetchScoreboard, fetchPbp: fetchPlayByPlayConditional, fetchBox: fetchBoxscoreConditional };
      for (const k of ['fetchScoreboard', 'fetchPbp', 'fetchBox'] as const) {
        const f = fallbackFeeds(real, espn);
        expect(await (f[k] as (id?: string) => Promise<unknown>)('0022600186')).toBe('espn');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stays on the NBA CDN while it answers', async () => {
    const nba = feeds('nba');
    const espn = feeds('espn');
    const f = fallbackFeeds(nba, espn);
    expect(await f.fetchScoreboard()).toBe('nba');
    expect(espn.fetchScoreboard).not.toHaveBeenCalled();
  });

  it('switches every feed to ESPN after the first 403', async () => {
    const nba = feeds('nba');
    nba.fetchScoreboard.mockRejectedValue(new NbaHttpError(403, '/scoreboard'));
    const espn = feeds('espn');
    const f = fallbackFeeds(nba, espn);
    expect(await f.fetchScoreboard()).toBe('espn');
    expect(await f.fetchPbp('0022600171')).toBe('espn');
    expect(nba.fetchPbp).not.toHaveBeenCalled();
  });

  it('rethrows other failures without switching', async () => {
    const nba = feeds('nba');
    nba.fetchScoreboard.mockRejectedValueOnce(new NbaHttpError(503, '/scoreboard'));
    const f = fallbackFeeds(nba, feeds('espn'));
    await expect(f.fetchScoreboard()).rejects.toThrow('503');
    expect(await f.fetchScoreboard()).toBe('nba');
  });

  it('starts on ESPN when asked to', async () => {
    const nba = feeds('nba');
    const f = fallbackFeeds(nba, feeds('espn'), true);
    expect(await f.fetchBox('x')).toBe('espn');
    expect(nba.fetchBox).not.toHaveBeenCalled();
  });
});

describe('playsReusingParser', () => {
  const play = (n: number, text = `play ${n}`) =>
    ({ id: `4019${n}`, sequenceNumber: String(n), text, team: { id: '5' }, participants: [{ athlete: { id: String(n) } }] });
  const plays = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => play(from + i));
  // Nested '},{"id":"' (header competitors) and a numeric-id "plays" (videos)
  // sit outside the plays array, as in real summaries.
  const doc = (ps: unknown[], score = 10) => ({
    header: { id: '1', competitions: [{ competitors: [{ id: '5', score }, { id: '19', score: 8 }] }] },
    boxscore: { teams: [{ team: { id: '5' } }] },
    videos: [{ id: 1, plays: [{ id: 2 }] }],
    plays: ps,
    winprobability: [{ playId: '40191' }],
    news: { articles: [{ id: 3 }] },
  });

  it('equals JSON.parse across appended, rewritten, reordered and removed plays', () => {
    const parse = playsReusingParser();
    const reordered = (ps: unknown[]) => {
      const { news, ...rest } = doc(ps);
      return { news, ...rest }; // a different key follows plays
    };
    const steps = [
      doc(plays(1, 20)),
      doc(plays(1, 23)),
      doc([...plays(1, 20), play(21, 'corrected'), ...plays(22, 23)]),
      reordered([...plays(1, 20), play(21, 'corrected'), ...plays(22, 24)]),
      doc(plays(1, 22), 12),
      doc(plays(1, 22), 14),
      doc([]),
      doc(plays(1, 5)),
      { header: { id: '1' } },
    ];
    for (const step of steps) expect(parse(JSON.stringify(step))).toEqual(step);
  });

  it('splits the work over begin() and finish() with the same result', () => {
    const parse = playsReusingParser();
    expect(parse.begin(JSON.stringify(doc(plays(1, 20))))).toBe(false); // nothing to reuse yet: parsed in full
    parse.finish();
    const next = doc([...plays(1, 19), play(20, 'corrected'), ...plays(21, 25)], 30);
    expect(parse.begin(JSON.stringify(next))).toBe(true);
    expect(parse.finish()).toEqual(next);
    expect(() => parse.finish()).toThrow();
  });

  it('reuses the play objects before the first changed play', () => {
    const parse = playsReusingParser();
    type Doc = { plays: unknown[] };
    const a = parse(JSON.stringify(doc(plays(1, 20)))) as Doc;
    const b = parse(JSON.stringify(doc(plays(1, 23)))) as Doc;
    expect(b.plays[19]).toBe(a.plays[19]);
    const c = parse(JSON.stringify(doc([...plays(1, 20), play(21, 'corrected'), ...plays(22, 23)]))) as Doc;
    expect(c.plays[19]).toBe(b.plays[19]);
    expect(c.plays[20]).not.toBe(b.plays[20]);
    expect(c.plays[20]).toEqual(play(21, 'corrected'));
  });
});

describe('memoEspnGet', () => {
  it('fetches ahead without parsing, parses the held body on get, and keeps unchanged bodies', async () => {
    let body = JSON.stringify({ a: 1 });
    const fetchMock = vi.fn(async () => new Response(body, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    try {
      const get = memoEspnGet();
      expect(await get.fetchAhead('https://espn.test/x')).toBe(true);
      const first = await get<{ a: number }>('https://espn.test/x');
      expect(first).toEqual({ a: 1 });
      expect(fetchMock).toHaveBeenCalledTimes(1); // get parsed the held body
      expect(await get.fetchAhead('https://espn.test/x')).toBe(false);
      expect(await get('https://espn.test/x')).toBe(first); // refetched, same bytes, same object
      body = JSON.stringify({ a: 2 });
      expect(await get.fetchAhead('https://espn.test/x')).toBe(true);
      expect(await get('https://espn.test/x')).toEqual({ a: 2 });
      body = JSON.stringify({ a: 3 });
      expect(get.parseAhead('https://espn.test/x')).toBe(false); // nothing held
      expect(await get.fetchAhead('https://espn.test/x')).toBe(true);
      expect(get.parseAhead('https://espn.test/x')).toBe(true);
      expect(get.parseAhead('https://espn.test/x')).toBe(false); // already begun
      const calls = fetchMock.mock.calls.length;
      expect(await get('https://espn.test/x')).toEqual({ a: 3 });
      expect(fetchMock).toHaveBeenCalledTimes(calls);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('nameIndex', () => {
  it('indexes a slice per step and resolves like the whole map, later rows winning', () => {
    const rows = [
      { nba_person_id: 1, display_name: 'Nikola Jokić' },
      { nba_person_id: 2, display_name: 'Kris Dunn' },
      { nba_person_id: 3, display_name: 'Nikola Jokic' }, // same name, later row
    ];
    const index = nameIndex(rows);
    expect(index.step(2)).toBe(false);
    expect(index.step(2)).toBe(true);
    const resolve = index.resolver();
    expect(resolve('9', 'Nikola Jokić')).toBe(3);
    expect(resolve('8', 'Kris Dunn Jr.')).toBe(2);
    expect(resolve('7', 'Nobody')).toBe(-7);
    expect(nameIndex(rows).resolver()('9', 'Nikola Jokic')).toBe(3); // resolver() finishes the rest
  });
});

describe('actionsConverter', () => {
  it('matches toActions and reuses the actions of unchanged play objects', () => {
    const convert = actionsConverter();
    const names = athleteNames(json);
    const everyone: typeof resolve = (id) => Number(id) || 1; // every player resolves
    const first = convert(json, everyone, names);
    expect(first).toEqual(toActions(json, everyone, names));
    const plays = json.plays!;
    const next: EspnSummaryJson = { ...json, plays: [...plays.slice(0, -1), { ...plays[plays.length - 1], text: 'changed' }] };
    const second = convert(next, everyone, names);
    expect(second).toEqual(toActions(next, everyone, names));
    expect(second[0]).toBe(first[0]);
    expect(second[second.length - 1]).not.toBe(first[first.length - 1]);
  });

  it('converts again a play whose player did not resolve', () => {
    const convert = actionsConverter();
    const names = athleteNames(json);
    let known = false;
    const late: typeof resolve = (id) => (known ? 7 : -Number(id || 0));
    const a = convert(json, late, names).filter((x) => x.personId !== 0);
    expect(a.every((x) => x.personId < 0)).toBe(true);
    known = true;
    expect(convert(json, late, names).filter((x) => x.personId !== 0).every((x) => x.personId === 7)).toBe(true);
  });
});
