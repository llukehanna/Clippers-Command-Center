import { describe, expect, it } from 'vitest';
import { buildNbaCareer, spanLabel, type TeamSumRow } from './nba-career';

const row = (o: Partial<TeamSumRow>): TeamSumRow => ({
  season_id: 2020, bucket: 'regular', team_id: 22, abbr: 'ORL', team: 'Magic', lac: false,
  first_date: '2020-12-23', last_date: '2021-03-20', best: 20,
  games: 10, pts: 100, reb: 50, ast: 20, stl: 0, stl_n: 10, blk: 0, blk_n: 10, tov: 0, tov_n: 10, pm: 0, pm_n: 10,
  min: 300, min_n: 10, fgm: 40, fga: 80, fg3m: 10, fg3a: 30, fg3_n: 10, ftm: 10, fta: 20, dd: 0, td: 0, g30: 0, g40: 0,
  ...o,
});
const den = (o: Partial<TeamSumRow>) => row({ team_id: 8, abbr: 'DEN', team: 'Nuggets', ...o });
const lac = (o: Partial<TeamSumRow>) => row({ team_id: 13, abbr: 'LAC', team: 'Clippers', lac: true, ...o });

const traded = [
  row({ season_id: 2019, first_date: '2019-10-23', last_date: '2020-08-31' }),
  row({}),
  den({ first_date: '2021-03-28', last_date: '2021-05-16', games: 30, pts: 600 }),
  den({ bucket: 'playoffs', first_date: '2021-05-22', last_date: '2021-06-13', games: 5, pts: 100, best: 29 }),
  den({ season_id: 2026, first_date: '2026-10-21', last_date: '2026-12-10' }),
  lac({ season_id: 2026, first_date: '2026-12-21', last_date: '2026-12-23', games: 2, pts: 32 }),
];

describe('buildNbaCareer', () => {
  it('is null for a player with no games', () => expect(buildNbaCareer([], null)).toBeNull());

  it('lists each team newest first, with a mid-season trade split between both', () => {
    const c = buildNbaCareer(traded, null)!;
    expect(c.stints.map((s) => [s.abbr, s.first_date, s.last_date, s.seasons, s.line.games])).toEqual([
      ['LAC', '2026-12-21', '2026-12-23', 1, 2],
      ['DEN', '2021-03-28', '2026-12-10', 2, 40],
      ['ORL', '2019-10-23', '2021-03-20', 2, 20],
    ]);
    expect(c.stints[1].line.pts_avg).toBeCloseTo(700 / 40);
  });

  it('counts a traded season once, and keeps playoffs out of the averages', () => {
    const c = buildNbaCareer(traded, null)!;
    expect(c.season_count).toBe(3);
    expect(c.team_count).toBe(3);
    expect(c.regular?.games).toBe(62);
    expect(c.playoffs?.games).toBe(5);
    expect(c.playoff_best).toBe(29);
    expect(c.seasons.map((s) => `${s.season_id} ${s.abbr}`)).toEqual(['2026 LAC', '2026 DEN', '2020 DEN', '2020 ORL', '2019 ORL']);
  });

  it('gives a return to an old team its own stint, but counts the team once', () => {
    const c = buildNbaCareer(
      [
        lac({ season_id: 2011, first_date: '2011-12-25', last_date: '2017-04-12' }),
        row({ season_id: 2017, first_date: '2017-10-17', last_date: '2018-04-11' }),
        lac({ season_id: 2025, first_date: '2025-10-22', last_date: '2025-12-01' }),
      ],
      null,
    )!;
    expect(c.stints.map((s) => s.abbr)).toEqual(['LAC', 'ORL', 'LAC']);
    expect(c.team_count).toBe(2);
  });

  it('puts the team he came back to first when he left and returned within a season', () => {
    const c = buildNbaCareer(
      [
        lac({ season_id: 2026, first_date: '2026-10-21', last_date: '2026-12-20' }),
        den({ season_id: 2026, first_date: '2026-11-10', last_date: '2026-11-20' }),
      ],
      null,
    )!;
    expect(c.stints.map((s) => s.abbr)).toEqual(['LAC', 'DEN']);
  });

  it('reads rows in any order', () => {
    expect(buildNbaCareer([...traded].reverse(), null)).toEqual(buildNbaCareer(traded, null));
  });
});

describe('spanLabel', () => {
  it('shows calendar years, short at the end', () => expect(spanLabel('2014-10-28', '2021-03-20', false)).toBe('2014–21'));
  it('shows one year once', () => expect(spanLabel('2021-02-01', '2021-05-16', false)).toBe('2021'));
  it('runs to now for the current team', () => expect(spanLabel('2026-12-21', '2026-12-23', true)).toBe('2026–now'));
  it('keeps the century when it changes', () => expect(spanLabel('1998-11-01', '2003-04-16', false)).toBe('1998–2003'));
});
