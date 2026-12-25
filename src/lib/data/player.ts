// src/lib/data/player.ts — moved from app/api/players/[player_id]/route.ts; the route and server pages both call loadPlayer().
// app/api/players/[player_id]/route.ts
// GET /api/players/{player_id} — Player detail with trend summary, charts, splits, and game log.
//
// All sections are scoped to one season: `season_id` query param (season start
// year, e.g. 2025 = 2025-26), defaulting to the DB-derived display season.
// season_averages and splits cover every final game the player logged that
// season; game_log is the most recent GAME_LOG_LIMIT of those games.

import { json, type ApiResult } from './result';
import { sql, LAC_NBA_TEAM_ID } from '@/src/lib/db';
import { buildMeta, buildError } from '@/src/lib/api-utils';
import { formatClock } from '@/src/lib/format';
import { getDisplaySeasonId, parseSeasonIdParam } from '@/src/lib/season';
import { GAME_TYPE_SQL, type GameType } from '@/src/lib/game-type';
import { PLAYED_SQL } from '@/src/lib/minutes';
import { composeFeed } from '../insights/compose';
import { toCardData } from '../insights/card';
import { playerSeasonHighs } from './season-highs';
import { INSIGHT_ROW_COLUMNS, INSIGHT_ROW_FROM, barFilter, type InsightDbRow } from './insight-quality';

const GAME_LOG_LIMIT = 25;

type RollingRow = {
  window_games: number;
  as_of_game_date: string;
  points: number | null;
  rebounds: number | null;
  assists: number | null;
  ts_pct: number | null;
  efg_pct: number | null;
  minutes: number | null;
};

type BoxScoreRow = {
  game_id: string;
  game_date: string;
  home_team_id: string;
  away_team_id: string;
  home_score: number | null;
  away_score: number | null;
  player_team_id: string;
  team_abbreviation: string;
  game_type: GameType;
  opp_abbreviation: string;
  minutes: string | null;
  points: number | null;
  rebounds: number | null;
  assists: number | null;
  steals: number | null;
  blocks: number | null;
  turnovers: number | null;
  fg_made: number | null;
  fg_attempted: number | null;
  fg3_made: number | null;
  fg3_attempted: number | null;
  ft_made: number | null;
  ft_attempted: number | null;
  plus_minus: number | null;
};

type SplitAgg = {
  pts_avg: number | null;
  ts_pct: number | null;
};

function computeSplits(rows: BoxScoreRowWithTs[]): {
  home: SplitAgg;
  away: SplitAgg;
  wins: SplitAgg;
  losses: SplitAgg;
} | null {
  if (rows.length === 0) return null;

  function avg(values: (number | null)[]): number | null {
    const nums = values.filter((v): v is number => v !== null);
    if (nums.length === 0) return null;
    return nums.reduce((a, b) => a + b, 0) / nums.length;
  }

  const homeRows = rows.filter((r) => r.player_team_id === r.home_team_id);
  const awayRows = rows.filter((r) => r.player_team_id === r.away_team_id);
  const winRows = rows.filter((r) => {
    const isHome = r.player_team_id === r.home_team_id;
    const homeWon =
      r.home_score !== null && r.away_score !== null && r.home_score > r.away_score;
    const awayWon =
      r.home_score !== null && r.away_score !== null && r.away_score > r.home_score;
    return isHome ? homeWon : awayWon;
  });
  const lossRows = rows.filter((r) => {
    const isHome = r.player_team_id === r.home_team_id;
    const homeWon =
      r.home_score !== null && r.away_score !== null && r.home_score > r.away_score;
    const awayWon =
      r.home_score !== null && r.away_score !== null && r.away_score > r.home_score;
    return isHome ? !homeWon : !awayWon;
  });

  return {
    home: {
      pts_avg: avg(homeRows.map((r) => r.points)),
      ts_pct: avg(homeRows.map((r) => r.ts_pct_computed)),
    },
    away: {
      pts_avg: avg(awayRows.map((r) => r.points)),
      ts_pct: avg(awayRows.map((r) => r.ts_pct_computed)),
    },
    wins: {
      pts_avg: avg(winRows.map((r) => r.points)),
      ts_pct: avg(winRows.map((r) => r.ts_pct_computed)),
    },
    losses: {
      pts_avg: avg(lossRows.map((r) => r.points)),
      ts_pct: avg(lossRows.map((r) => r.ts_pct_computed)),
    },
  };
}

// Extended BoxScoreRow with computed ts_pct
type BoxScoreRowWithTs = BoxScoreRow & { ts_pct_computed: number | null };

function computeTs(row: BoxScoreRow): number | null {
  const pts = row.points ?? 0;
  const fga = row.fg_attempted ?? 0;
  const fta = row.ft_attempted ?? 0;
  const tsa = fga + 0.44 * fta;
  if (tsa === 0) return null;
  return pts / (2 * tsa);
}

/** Leaves out games he sat out; the queries here alias the box scores as gpbs. */
const PLAYED = PLAYED_SQL.replaceAll('pb.', 'gpbs.');

export async function loadPlayer(player_id: string, url: URL): Promise<ApiResult> {
  try {
    // Validate player_id is a numeric string
    if (!/^\d+$/.test(player_id)) {
      return json(buildError('NOT_FOUND', 'Player not found'), { status: 404 });
    }

    const seasonParam = parseSeasonIdParam(url.searchParams.get('season_id'));
    if (seasonParam === null) {
      return json(
        buildError('BAD_REQUEST', 'season_id must be a 4-digit season start year'),
        { status: 400 }
      );
    }
    // Default: the latest season the player has a completed game in (capped
    // at the app's display season), so a player who hasn't played yet this
    // season still shows last season instead of an empty page.
    // lac_only=true: Clippers games only (the profile page shows a player's
    // Clippers years, so a season split by a trade shows only the LAC part).
    const lacOnly = url.searchParams.get('lac_only') === 'true';
    const lacFilter = lacOnly
      ? sql`AND gpbs.team_id = (SELECT team_id FROM teams WHERE nba_team_id = ${LAC_NBA_TEAM_ID})`
      : sql``;
    const displaySeasonId = await getDisplaySeasonId();
    let seasonId = seasonParam ?? displaySeasonId;
    // The player and their latest season are independent lookups: run them together.
    const [latestRows, playerRows] = await Promise.all([
      seasonParam === undefined
        ? sql<{ season_id: number | null }[]>`
            SELECT MAX(g.season_id)::int AS season_id
            FROM game_player_box_scores gpbs
            JOIN games g ON g.game_id = gpbs.game_id
            WHERE gpbs.player_id = ${player_id}::bigint
              AND g.season_id <= ${displaySeasonId}
              AND lower(g.status) = 'final'
              AND ${sql.unsafe(PLAYED)}
              ${lacFilter}
          `
        : Promise.resolve([] as { season_id: number | null }[]),
      // 1. Fetch the player
      sql<Array<{ player_id: string; display_name: string; position: string | null }>>`
        SELECT
          player_id::text,
          display_name,
          position
        FROM players
        WHERE player_id = ${player_id}::bigint
      `,
    ]);
    const latest = latestRows[0];
    if (seasonParam === undefined && latest?.season_id != null) seasonId = latest.season_id;

    if (playerRows.length === 0) {
      return json(buildError('NOT_FOUND', 'Player not found'), { status: 404 });
    }

    const player = playerRows[0];

    // 2. Run parallel queries
    const [trendRows, chartRows, boxScoreRows, insightRows] = await Promise.all([
      // A: Latest rolling stats (window=10) in the season for trend summary
      sql<Array<RollingRow>>`
        SELECT
          window_games,
          as_of_game_date::text,
          points::float8    AS points,
          rebounds::float8  AS rebounds,
          assists::float8   AS assists,
          ts_pct::float8    AS ts_pct,
          efg_pct::float8   AS efg_pct,
          minutes::float8   AS minutes
        FROM rolling_player_stats
        WHERE player_id = ${player_id}::bigint
          AND season_id = ${seasonId}
          AND window_games = 10
        ORDER BY as_of_game_date DESC
        LIMIT 1
      `,

      // B: All rolling stats in the season for charts (ascending date)
      sql<Array<RollingRow>>`
        SELECT
          window_games,
          as_of_game_date::text,
          points::float8    AS points,
          rebounds::float8  AS rebounds,
          assists::float8   AS assists,
          ts_pct::float8    AS ts_pct,
          efg_pct::float8   AS efg_pct,
          minutes::float8   AS minutes
        FROM rolling_player_stats
        WHERE player_id = ${player_id}::bigint
          AND season_id = ${seasonId}
        ORDER BY as_of_game_date ASC
      `,

      // C: Every final game the player logged in the season (newest first),
      //    for season averages + splits; game_log is sliced from this below.
      sql<Array<BoxScoreRow>>`
        SELECT
          gpbs.game_id::text,
          g.game_date::text,
          g.home_team_id::text,
          g.away_team_id::text,
          g.home_score,
          g.away_score,
          gpbs.team_id::text  AS player_team_id,
          tm.abbreviation     AS team_abbreviation,
          opp.abbreviation    AS opp_abbreviation,
          ${sql.unsafe(GAME_TYPE_SQL)} AS game_type,
          gpbs.minutes,
          gpbs.points,
          gpbs.rebounds,
          gpbs.assists,
          gpbs.steals,
          gpbs.blocks,
          gpbs.turnovers,
          gpbs.fg_made,
          gpbs.fg_attempted,
          gpbs.fg3_made,
          gpbs.fg3_attempted,
          gpbs.ft_made,
          gpbs.ft_attempted,
          gpbs.plus_minus
        FROM game_player_box_scores gpbs
        JOIN games g ON g.game_id = gpbs.game_id
        JOIN teams tm ON tm.team_id = gpbs.team_id
        JOIN teams opp ON opp.team_id = (
          CASE
            WHEN gpbs.team_id = g.home_team_id THEN g.away_team_id
            ELSE g.home_team_id
          END
        )
        WHERE gpbs.player_id = ${player_id}::bigint
          AND g.season_id = ${seasonId}
          AND lower(g.status) = 'final'
          AND ${sql.unsafe(PLAYED)}
          ${lacFilter}
        ORDER BY g.game_date DESC, g.game_id DESC
      `,

      // D: Player-surface insights, only when the page shows the display season (Ruling 17).
      //    A failure logs and hides the section; it never fails the page.
      seasonId === displaySeasonId
        ? sql<InsightDbRow[]>`
            SELECT ${sql.unsafe(INSIGHT_ROW_COLUMNS)}
            FROM ${sql.unsafe(INSIGHT_ROW_FROM)}
            WHERE i.surface = 'player' AND i.player_id = ${player_id}::bigint AND i.is_active = true
              AND i.season_id = ${seasonId}
            ORDER BY (i.category = 'milestone_progress') DESC, i.importance DESC, i.insight_id ASC
            LIMIT 60
          `.catch((err: unknown) => {
            console.error('[GET /api/players/{player_id}] insights failed:', err);
            return [] as InsightDbRow[];
          })
        : Promise.resolve([] as InsightDbRow[]),
    ]);

    // 2b. Insights. milestone_progress rows carry no frame, so they skip the bar and feed the
    //     Milestone watch only (Ruling 16); everything else passes the bar once.
    const isMilestone = (r: InsightDbRow) => r.category === 'milestone_progress';
    const barred = await barFilter(insightRows.filter((r) => !isMilestone(r)));
    const plainCards = barred.cards.filter((r): r is typeof r & { surface: NonNullable<typeof r.surface> } => r.surface !== null);
    const insights = composeFeed(plainCards, 'player_page').map(toCardData);
    const milestones = insightRows.flatMap((r) =>
      isMilestone(r) && r.evidence?.type === 'milestone_progress'
        && Number.isFinite(r.evidence.current) && Number.isFinite(r.evidence.target) && r.evidence.target > r.evidence.current
        ? [{ insight_id: r.insight_id, headline: r.headline, current: r.evidence.current, target: r.evidence.target, label: r.evidence.label }]
        : []);

    // 3. Build trend_summary
    const trendSummary =
      trendRows.length === 0
        ? null
        : {
            window_games: trendRows[0].window_games,
            minutes_avg: trendRows[0].minutes,
            pts_avg: trendRows[0].points,
            reb_avg: trendRows[0].rebounds,
            ast_avg: trendRows[0].assists,
            ts_pct: trendRows[0].ts_pct,
            efg_pct: trendRows[0].efg_pct,
          };

    // 4. Build charts — split by window_games, empty arrays when no data, NEVER zeroes
    const l5ChartRows = chartRows.filter((r) => r.window_games === 5);
    const l10ChartRows = chartRows.filter((r) => r.window_games === 10);

    const charts = {
      rolling_pts_l5: l5ChartRows.map((r) => ({ game_date: r.as_of_game_date, value: r.points })),
      rolling_pts_l10: l10ChartRows.map((r) => ({ game_date: r.as_of_game_date, value: r.points })),
      rolling_ts_l5: l5ChartRows.map((r) => ({ game_date: r.as_of_game_date, value: r.ts_pct })),
      rolling_ts_l10: l10ChartRows.map((r) => ({ game_date: r.as_of_game_date, value: r.ts_pct })),
      rolling_reb_l5: l5ChartRows.map((r) => ({ game_date: r.as_of_game_date, value: r.rebounds })),
      rolling_reb_l10: l10ChartRows.map((r) => ({ game_date: r.as_of_game_date, value: r.rebounds })),
      rolling_ast_l5: l5ChartRows.map((r) => ({ game_date: r.as_of_game_date, value: r.assists })),
      rolling_ast_l10: l10ChartRows.map((r) => ({ game_date: r.as_of_game_date, value: r.assists })),
    };

    // 5. Build splits — compute ts_pct from raw shooting stats
    const boxScoreRowsWithTs: BoxScoreRowWithTs[] = boxScoreRows.map((r) => ({
      ...r,
      ts_pct_computed: computeTs(r),
    }));
    // Season averages and splits are regular season only (the usual season
    // line); the game log below keeps every game, labelled.
    const regularSeasonRows = boxScoreRowsWithTs.filter((r) => r.game_type === 'regular');
    const splits = computeSplits(regularSeasonRows);

    // 5b. Compute season averages from all of the season's box score rows
    function avg(vals: (number | null)[]): number | null {
      const nums = vals.filter((v): v is number => v !== null);
      if (nums.length === 0) return null;
      return nums.reduce((a, b) => a + b, 0) / nums.length;
    }

    const season_averages =
      regularSeasonRows.length === 0
        ? null
        : {
            games: regularSeasonRows.length,
            pts_avg: avg(regularSeasonRows.map((r) => r.points)),
            reb_avg: avg(regularSeasonRows.map((r) => r.rebounds)),
            ast_avg: avg(regularSeasonRows.map((r) => r.assists)),
            ts_pct: avg(regularSeasonRows.map((r) => r.ts_pct_computed)),
          };

    // 6. Build game log
    const gameLog = boxScoreRowsWithTs.slice(0, GAME_LOG_LIMIT).map((r) => {
      const isHome = r.player_team_id === r.home_team_id;
      return {
        game_id: r.game_id,
        game_date: r.game_date,
        opp: r.opp_abbreviation,
        team: r.team_abbreviation,
        game_type: r.game_type,
        home_away: isHome ? 'home' : 'away',
        MIN: r.minutes ? formatClock(r.minutes) : '', // NBA box scores store "PT34M12.00S"
        PTS: r.points ?? 0,
        REB: r.rebounds ?? 0,
        AST: r.assists ?? 0,
        FG: `${r.fg_made ?? 0}-${r.fg_attempted ?? 0}`,
        '3PT': `${r.fg3_made ?? 0}-${r.fg3_attempted ?? 0}`,
        FT: `${r.ft_made ?? 0}-${r.ft_attempted ?? 0}`,
        '+/-': r.plus_minus ?? 0,
        ts_pct_computed: r.ts_pct_computed,
      };
    });

    return json(
      {
        meta: buildMeta('mixed', 600),
        season_id: seasonId,
        player,
        trend_summary: trendSummary,
        season_averages,
        charts,
        splits,
        game_log: gameLog,
        insights,
        milestones,
        season_highs: playerSeasonHighs(regularSeasonRows.map((r) => ({
          game_id: r.game_id, game_date: r.game_date, opp_abbreviation: r.opp_abbreviation,
          home: r.player_team_id === r.home_team_id,
          points: r.points, rebounds: r.rebounds, assists: r.assists, fg3_made: r.fg3_made,
        }))),
      },
      {
        headers: {
          'Cache-Control': 'public, max-age=600',
        },
      }
    );
  } catch (err) {
    console.error('[GET /api/players/{player_id}] Unexpected error:', err);
    return json(buildError('INTERNAL_ERROR', 'Failed to fetch player detail'), {
      status: 500,
    });
  }
}
