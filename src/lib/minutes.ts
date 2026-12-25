// src/lib/minutes.ts
// Player minutes are stored in the provider's format: NBA box scores use
// ISO-8601 durations ("PT34M12.00S"), older balldontlie rows "34:12" or "34".

/**
 * SQL expression (for game_player_box_scores alias `pb`) converting
 * pb.minutes to seconds; unparseable values (NULL, '', 'DNP') count as 0.
 */
export const MINUTES_SECONDS_SQL = `(CASE
  WHEN pb.minutes ~ '^PT' THEN
      COALESCE(substring(pb.minutes FROM 'PT(\\d+)M')::numeric, 0) * 60
    + COALESCE(substring(pb.minutes FROM '([\\d.]+)S$')::numeric, 0)
  WHEN pb.minutes ~ '^\\d+(:\\d+)?$' THEN
      split_part(pb.minutes, ':', 1)::numeric * 60
    + COALESCE(NULLIF(split_part(pb.minutes, ':', 2), '')::numeric, 0)
  ELSE 0 END)`;

/**
 * SQL predicate (alias `pb`): the player got into the game. Imported seasons
 * (about 1996 to 2020) also have a row for each player who sat out, with no
 * minutes and no stats; counting those lowers every per-game average.
 */
export const PLAYED_SQL = `(${MINUTES_SECONDS_SQL} > 0
  OR COALESCE(pb.points, 0) + COALESCE(pb.rebounds, 0) + COALESCE(pb.assists, 0) + COALESCE(pb.steals, 0)
   + COALESCE(pb.blocks, 0) + COALESCE(pb.turnovers, 0) + COALESCE(pb.fg_attempted, 0) + COALESCE(pb.ft_attempted, 0) > 0)`;
