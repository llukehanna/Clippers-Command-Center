// src/lib/data/nba-career.ts
// A player's whole NBA career, every team included: his stint with each team,
// season lines, career averages and career high. Pure; loadPlayerCareer runs
// the queries.

import { careerLine, toSeason, type CareerLine, type CareerSeason, type SumRow } from './career-line';

/** One season with one team, regular season or playoffs. */
export interface TeamSumRow extends SumRow {
  team_id: number;
  /** Current franchise abbreviation and nickname: a team that moved stays one team. */
  abbr: string;
  team: string;
  lac: boolean;
  first_date: string;
  last_date: string;
  /** Most points in a game. */
  best: number | null;
}

export interface NbaHigh {
  points: number;
  game_date: string;
  team: string;
  opp: string;
  home: boolean;
}

/** An unbroken run with one team. */
export interface NbaStint {
  abbr: string;
  team: string;
  lac: boolean;
  first_date: string;
  last_date: string;
  seasons: number;
  line: CareerLine;
}

export interface NbaCareer {
  season_count: number;
  team_count: number;
  regular: CareerLine | null;
  playoffs: CareerLine | null;
  playoff_best: number | null;
  /** Newest first. */
  stints: NbaStint[];
  /** Regular season, newest first; a season split by a trade has a row per team. */
  seasons: Array<CareerSeason & { abbr: string }>;
  high: NbaHigh | null;
}

export function buildNbaCareer(rows: TeamSumRow[], high: NbaHigh | null): NbaCareer | null {
  // By last game, so the team he is on now comes out newest even when he left and came back within a season.
  const byDate = [...rows].sort((a, b) => a.last_date.localeCompare(b.last_date) || a.first_date.localeCompare(b.first_date));
  const regular = byDate.filter((r) => r.bucket === 'regular');
  const playoffs = byDate.filter((r) => r.bucket === 'playoffs');
  if (regular.length === 0) return null;

  const runs: TeamSumRow[][] = [];
  for (const r of regular) {
    const run = runs.at(-1);
    if (run && run[0].team_id === r.team_id) run.push(r);
    else runs.push([r]);
  }

  return {
    season_count: new Set(regular.map((r) => r.season_id)).size,
    team_count: new Set(regular.map((r) => r.team_id)).size,
    regular: careerLine(regular),
    playoffs: careerLine(playoffs),
    playoff_best: playoffs.length ? Math.max(...playoffs.map((r) => r.best ?? 0)) : null,
    stints: runs
      .map((run) => ({
        abbr: run[0].abbr,
        team: run[0].team,
        lac: run[0].lac,
        first_date: run[0].first_date,
        last_date: run[run.length - 1].last_date,
        seasons: new Set(run.map((r) => r.season_id)).size,
        line: careerLine(run)!,
      }))
      .reverse(),
    seasons: regular.map((r) => ({ ...toSeason(r), abbr: r.abbr })).reverse(),
    high,
  };
}

/** "2014–21", "2021" within one year, "2026–now" for the team he is on. */
export function spanLabel(first: string, last: string, current: boolean): string {
  const from = first.slice(0, 4);
  const to = last.slice(0, 4);
  if (current) return `${from}–now`;
  if (from === to) return from;
  return `${from}–${from.slice(0, 2) === to.slice(0, 2) ? to.slice(2) : to}`;
}
