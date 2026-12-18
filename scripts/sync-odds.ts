// scripts/sync-odds.ts
// Orchestrator: fetch NBA odds, filter to Clippers games, insert into odds_snapshots
// only when a game's line differs from its newest stored snapshot. Every game
// seen is confirmed in app_kv ODDS_CONFIRMED_KEY, which keeps a stable line
// fresh for getLatestOdds (src/lib/odds.ts) without a duplicate row.
// Provider (fetch) failure causes a logged warning and clean exit (exit 0) — non-fatal.
// Database failures exit non-zero so the workflow surfaces them.

import { appendFileSync } from 'node:fs';
import { sql } from './lib/db.js';
import { TheOddsApiAdapter } from './lib/odds-client.js';
import { setCheckpoint } from './lib/upserts.js';
import { easternDateOf } from './lib/schedule-utils.js';
import { sameLine, type OddsLine } from './lib/odds-line.js';
import { ODDS_CONFIRMED_KEY, type OddsEvent } from '../src/lib/types/odds.js';

async function main(): Promise<void> {
  // Guard: require API key before doing anything
  if (!process.env.ODDS_API_KEY) {
    console.error('ODDS_API_KEY not set');
    process.exit(1);
  }

  const adapter = new TheOddsApiAdapter();

  let events: OddsEvent[] = [];
  try {
    events = await adapter.fetchNBAOdds();
  } catch (err) {
    console.warn('Odds sync failed — skipping:', err);
    process.exit(0);
  }

  // Filter to Clippers games
  const clippersEvents = events.filter(
    e => e.home_team.includes('Clippers') || e.away_team.includes('Clippers')
  );
  console.log(`Found ${clippersEvents.length} Clippers games from provider`);

  let inserted = 0;
  let unchanged = 0;
  const confirmedAt = new Date().toISOString();
  const confirmed: Record<string, string> = {};

  for (const event of clippersEvents) {
    try {
      // games.game_date is the Eastern date; commence_time is UTC, so a 7:30pm PT
      // tipoff would otherwise match the next day's (wrong or missing) game.
      const gameDate = easternDateOf(event.commence_time);
      if (!gameDate) {
        console.warn(`Unparseable commence_time ${event.commence_time} — skipping`);
        continue;
      }

      // Look up the Clippers team id in teams table
      // Then find the matching game by date and team participation
      const [gameRow] = await sql<{ game_id: string }[]>`
        SELECT game_id::text
        FROM games
        WHERE game_date = ${gameDate}
          AND (
            home_team_id = (
              SELECT team_id FROM teams WHERE name ILIKE '%clippers%' LIMIT 1
            )
            OR
            away_team_id = (
              SELECT team_id FROM teams WHERE name ILIKE '%clippers%' LIMIT 1
            )
          )
        LIMIT 1
      `;

      if (!gameRow) {
        console.warn(`No game_id match for ${event.commence_time} — skipping`);
        continue;
      }

      const gameId = gameRow.game_id;
      const { snapshot } = event;
      confirmed[gameId] = confirmedAt;

      const [last] = await sql<OddsLine[]>`
        SELECT spread_home::float8 AS spread_home, spread_away::float8 AS spread_away,
               moneyline_home, moneyline_away, total_points::float8 AS total_points
        FROM odds_snapshots
        WHERE game_id = ${gameId}::bigint AND provider = ${adapter.providerKey}
        ORDER BY captured_at DESC
        LIMIT 1
      `;
      if (sameLine(last, snapshot)) {
        console.log(`[${gameDate}] Clippers line unchanged (game_id: ${gameId})`);
        unchanged++;
        continue;
      }

      // Build raw payload for storage
      const rawPayload = {
        provider_event_id: event.provider_event_id,
        commence_time:     event.commence_time,
        home_team:         event.home_team,
        away_team:         event.away_team,
        ...snapshot,
      };

      await sql`
        INSERT INTO odds_snapshots (
          game_id, provider, captured_at,
          spread_home, spread_away,
          moneyline_home, moneyline_away,
          total_points, raw_payload
        )
        VALUES (
          ${gameId}::bigint, ${adapter.providerKey}, now(),
          ${snapshot.spread_home}, ${snapshot.spread_away},
          ${snapshot.moneyline_home}, ${snapshot.moneyline_away},
          ${snapshot.total_points}, ${sql.json(rawPayload)}
        )
        ON CONFLICT (game_id, provider, captured_at) DO NOTHING
      `;

      console.log(`[${gameDate}] Clippers odds inserted (game_id: ${gameId})`);
      inserted++;
    } catch (err) {
      // Everything in this block is a DB read/write — fail loudly.
      console.error('Odds sync DB write failed:', err);
      await sql.end({ timeout: 5 }).catch(() => {});
      process.exit(1);
    }
  }

  // Confirm every line seen this run (merged into the stored map; entries
  // older than 2 days are dropped, as nothing reads them past 24 hours).
  if (Object.keys(confirmed).length > 0) {
    await sql`
      INSERT INTO app_kv (key, value, updated_at)
      VALUES (${ODDS_CONFIRMED_KEY}, ${sql.json(confirmed)}, now())
      ON CONFLICT (key) DO UPDATE SET
        value = COALESCE(
          (SELECT jsonb_object_agg(e.key, e.value)
             FROM jsonb_each(app_kv.value || EXCLUDED.value) AS e
            WHERE (e.value #>> '{}')::timestamptz > now() - interval '2 days'),
          '{}'::jsonb),
        updated_at = now()
    `;
  }

  // Record successful sync checkpoint
  await setCheckpoint('odds_sync:last_success_at', Date.now());

  console.log(`sync-odds complete: ${inserted} rows inserted, ${unchanged} lines unchanged`);
  // sync-odds.yml rebuilds the site only when this run stored new snapshots:
  // pages show the latest line, its captured_at and the line-movement series,
  // and a row is stored only when the line moved; an unchanged line, a
  // provider outage (exit above) or no Clippers lines changes nothing.
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `inserted=${inserted}\n`);
  await sql.end();
}

main().catch(async (err) => {
  console.error('sync-odds failed:', err);
  await sql.end({ timeout: 5 }).catch(() => {});
  process.exit(1);
});
