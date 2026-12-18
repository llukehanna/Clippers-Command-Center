// What a sync's data looks like, as one hash, so its workflow can dispatch
// deploy-app only when the sync changed something the site shows (the sync
// runs between a "before" and an "after" fingerprint, while Neon is awake for
// it anyway). Bookkeeping timestamps (created_at, updated_at, fetched_at)
// are left out: an upsert that rewrites a row with the same values moves them.
// Table names are fixed here, never user input.

export const FINGERPRINT_SCOPES = {
  // sync-schedule + backfill-schedule-nba: Clippers games (this season and
  // last, and every future one), seasons, teams.
  schedule: [
    `all_games t JOIN teams lac ON lac.abbreviation = 'LAC' AND lac.team_id IN (t.home_team_id, t.away_team_id)
     WHERE t.game_date >= (now() AT TIME ZONE 'America/New_York')::date - 400`,
    'seasons t',
    'teams t',
  ],
  // sync-franchise-moves (lib/franchise/sync-moves.ts → history/write.ts).
  'franchise-moves': ['transactions t', 'transaction_parts t', 'person_xref t', 'draft_picks t', 'pick_swaps t', 'players t'],
} as const;

export type FingerprintScope = keyof typeof FINGERPRINT_SCOPES;

export function isFingerprintScope(s: string): s is FingerprintScope {
  return Object.hasOwn(FINGERPRINT_SCOPES, s);
}

/** One md5 per source: every row as JSON minus bookkeeping timestamps, sorted. */
export function fingerprintSql(source: string): string {
  return `SELECT md5(coalesce(string_agg(x, '|' ORDER BY x), '')) AS h
FROM (SELECT (to_jsonb(t) - 'created_at' - 'updated_at' - 'fetched_at')::text AS x FROM ${source}) s`;
}
