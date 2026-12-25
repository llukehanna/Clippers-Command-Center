// src/lib/data/career-line.ts
// Turns summed box-score rows into averages, percentages and totals. Pure.

export interface CareerLine {
  games: number;
  pts_avg: number | null;
  reb_avg: number | null;
  ast_avg: number | null;
  min_avg: number | null;
  stl_avg: number | null;
  blk_avg: number | null;
  tov_avg: number | null;
  pm_avg: number | null;
  /** 0–1 shooting percentages from the period's totals. */
  ts_pct: number | null;
  fg_pct: number | null;
  fg3_pct: number | null;
  ft_pct: number | null;
  fg3_made: number;
  pts_total: number;
  reb_total: number;
  ast_total: number;
  stl_total: number;
  blk_total: number;
  double_doubles: number;
  triple_doubles: number;
  games_30: number;
  games_40: number;
}

export interface CareerSeason extends CareerLine {
  season_id: number;
}

/** Raw sums per season and bucket; averages are derived in careerLine(). */
export interface SumRow {
  season_id: number;
  bucket: 'regular' | 'playoffs' | 'play_in';
  games: number;
  pts: number;
  reb: number;
  ast: number;
  stl: number;
  stl_n: number;
  blk: number;
  blk_n: number;
  tov: number;
  tov_n: number;
  pm: number;
  pm_n: number;
  min: number;
  min_n: number;
  fgm: number;
  fga: number;
  fg3m: number;
  fg3a: number;
  fg3_n: number;
  ftm: number;
  fta: number;
  dd: number;
  td: number;
  g30: number;
  g40: number;
}

const ratio = (a: number, b: number): number | null => (b > 0 ? a / b : null);

const SUM_KEYS = [
  'games', 'pts', 'reb', 'ast', 'stl', 'stl_n', 'blk', 'blk_n', 'tov', 'tov_n', 'pm', 'pm_n', 'min', 'min_n',
  'fgm', 'fga', 'fg3m', 'fg3a', 'fg3_n', 'ftm', 'fta', 'dd', 'td', 'g30', 'g40',
] as const;

/** Combine season rows into one line (a career, or a single season). */
export function careerLine(rows: SumRow[]): CareerLine | null {
  if (rows.length === 0) return null;
  const t = Object.fromEntries(SUM_KEYS.map((k) => [k, rows.reduce((n, r) => n + Number(r[k] ?? 0), 0)])) as Record<
    (typeof SUM_KEYS)[number],
    number
  >;
  return {
    games: t.games,
    pts_avg: ratio(t.pts, t.games),
    reb_avg: ratio(t.reb, t.games),
    ast_avg: ratio(t.ast, t.games),
    min_avg: ratio(t.min, t.min_n),
    stl_avg: ratio(t.stl, t.stl_n),
    blk_avg: ratio(t.blk, t.blk_n),
    tov_avg: ratio(t.tov, t.tov_n),
    pm_avg: ratio(t.pm, t.pm_n),
    ts_pct: ratio(t.pts, 2 * (t.fga + 0.44 * t.fta)),
    fg_pct: ratio(t.fgm, t.fga),
    // Before the three-point line (and in feeds without it) there are no attempts to divide by.
    fg3_pct: t.fg3_n > 0 ? ratio(t.fg3m, t.fg3a) : null,
    ft_pct: ratio(t.ftm, t.fta),
    fg3_made: t.fg3m,
    pts_total: t.pts,
    reb_total: t.reb,
    ast_total: t.ast,
    stl_total: t.stl,
    blk_total: t.blk,
    double_doubles: t.dd,
    triple_doubles: t.td,
    games_30: t.g30,
    games_40: t.g40,
  };
}

export const toSeason = (r: SumRow): CareerSeason => ({ season_id: r.season_id, ...careerLine([r])! });
