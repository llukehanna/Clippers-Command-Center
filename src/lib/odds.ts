// src/lib/odds.ts
// Query helper for odds data — reads from odds_snapshots table.
// Imported by Phase 9 API routes via src/lib/.

import { sql } from './db';
import { ODDS_CONFIRMED_KEY, type OddsSnapshot } from './types/odds';

/**
 * Returns the most recent OddsSnapshot for a given game if it is fresh, or
 * null. Fresh: captured, or confirmed unchanged by a later sync-odds run
 * (app_kv ODDS_CONFIRMED_KEY), within the last 24 hours. sync-odds stores a
 * row only when the line moves, so captured_at is when this line appeared.
 *
 * @param gameId - Internal DB game_id (bigint as string)
 * @returns OddsSnapshot | null
 */
export async function getLatestOdds(gameId: string): Promise<OddsSnapshot | null> {
  const rows = await sql<OddsSnapshot[]>`
    SELECT
      spread_home::float8   AS spread_home,
      spread_away::float8   AS spread_away,
      moneyline_home,
      moneyline_away,
      total_points::float8  AS total_points,
      captured_at::text     AS captured_at
    FROM odds_snapshots
    WHERE game_id = ${gameId}::bigint
      AND GREATEST(
            captured_at,
            (SELECT (kv.value ->> ${gameId})::timestamptz FROM app_kv kv WHERE kv.key = ${ODDS_CONFIRMED_KEY})
          ) > now() - INTERVAL '24 hours'
    ORDER BY captured_at DESC
    LIMIT 1
  `;

  const [row] = rows;
  return row ?? null;
}
