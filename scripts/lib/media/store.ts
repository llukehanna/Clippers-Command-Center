// scripts/lib/media/store.ts
// media_items writes. A lower priority number replaces an existing story's
// source/url/title; engagement and comment counts always refresh. A row whose
// values would not change is left alone (no update, no new row version).
import { sql as rootSql } from '../db.js';
import type { Db } from '../upserts.js';
import { isHttpUrl, MEDIA_RETENTION_DAYS } from './normalize.js';
import { MEDIA_HEALTH_KEY, type SourceHealth } from './health.js';
import type { MediaItemInput } from './types.js';

export { MEDIA_RETENTION_DAYS };

/**
 * Items whose url isn't http(s) are dropped; a non-http(s) thumbnailUrl or
 * embedUrl is written as null (the UI puts these straight into href/src).
 */
export async function upsertMediaItems(items: MediaItemInput[], db: Db = rootSql): Promise<number> {
  const safe = items
    .filter((i) => isHttpUrl(i.url))
    .map((i) => ({
      ...i,
      thumbnailUrl: isHttpUrl(i.thumbnailUrl) ? i.thumbnailUrl : null,
      embedUrl: isHttpUrl(i.embedUrl) ? i.embedUrl : null,
    }));
  if (safe.length === 0) return 0;
  const rows = safe.map((i) => ({
    kind: i.kind, source: i.source, url: i.url, dedup_key: i.dedupKey, title: i.title, author: i.author,
    published_at: i.publishedAt, engagement: i.engagement, comments: i.comments,
    thumbnail_url: i.thumbnailUrl, embed_url: i.embedUrl, priority: i.priority, feed_rank: i.feedRank,
  }));
  const result = await db`
    INSERT INTO media_items ${db(rows)}
    ON CONFLICT (dedup_key) DO UPDATE SET
      engagement    = EXCLUDED.engagement,
      comments      = EXCLUDED.comments,
      thumbnail_url = COALESCE(EXCLUDED.thumbnail_url, media_items.thumbnail_url),
      source        = CASE WHEN EXCLUDED.priority < media_items.priority THEN EXCLUDED.source ELSE media_items.source END,
      url           = CASE WHEN EXCLUDED.priority < media_items.priority THEN EXCLUDED.url ELSE media_items.url END,
      title         = CASE WHEN EXCLUDED.priority < media_items.priority THEN EXCLUDED.title ELSE media_items.title END,
      author        = CASE WHEN EXCLUDED.priority < media_items.priority THEN EXCLUDED.author ELSE media_items.author END,
      priority      = LEAST(EXCLUDED.priority, media_items.priority),
      feed_rank     = EXCLUDED.feed_rank,
      fetched_at    = now()
    WHERE (media_items.engagement, media_items.comments, media_items.thumbnail_url, media_items.source,
           media_items.url, media_items.title, media_items.author, media_items.priority, media_items.feed_rank)
      IS DISTINCT FROM
          (EXCLUDED.engagement, EXCLUDED.comments, COALESCE(EXCLUDED.thumbnail_url, media_items.thumbnail_url),
           CASE WHEN EXCLUDED.priority < media_items.priority THEN EXCLUDED.source ELSE media_items.source END,
           CASE WHEN EXCLUDED.priority < media_items.priority THEN EXCLUDED.url ELSE media_items.url END,
           CASE WHEN EXCLUDED.priority < media_items.priority THEN EXCLUDED.title ELSE media_items.title END,
           CASE WHEN EXCLUDED.priority < media_items.priority THEN EXCLUDED.author ELSE media_items.author END,
           LEAST(EXCLUDED.priority, media_items.priority), EXCLUDED.feed_rank)
  `;
  return result.count;
}

export async function pruneMedia(db: Db = rootSql, now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - MEDIA_RETENTION_DAYS * 86_400_000).toISOString();
  const result = await db`DELETE FROM media_items WHERE published_at < ${cutoff}::timestamptz`;
  return result.count;
}

/**
 * Clears stale ranks before a fresh Reddit fetch is upserted, so a post that
 * fell out of the hot list this run doesn't keep last run's feed_rank.
 * `keep`: the dedup keys about to be upserted, which set their own rank, so
 * their rows aren't written twice.
 */
export async function clearFeedRanks(source: string, keep: readonly string[] = [], db: Db = rootSql): Promise<number> {
  const result = await db`
    UPDATE media_items SET feed_rank = NULL
    WHERE source = ${source} AND feed_rank IS NOT NULL AND NOT (dedup_key = ANY(${keep as string[]}::text[]))
  `;
  return result.count;
}

const ROSTER_KEY = 'roster:LAC';

/** Current Clippers roster names from the nightly roster snapshot; [] when absent. */
export async function loadRosterNames(db: Db = rootSql): Promise<string[]> {
  const rows = await db<{ players: unknown }[]>`
    SELECT (value->'players')::jsonb AS players FROM app_kv WHERE key = ${ROSTER_KEY}
  `;
  const players = rows[0]?.players;
  if (!Array.isArray(players)) return [];
  return players.flatMap((p) => {
    const name = (p as { name?: unknown } | null)?.name;
    return typeof name === 'string' && name ? [name] : [];
  });
}

/** Per-source health from app_kv; {} when missing or not a plain object. */
export async function loadSourceHealth(db: Db = rootSql): Promise<SourceHealth> {
  const rows = await db<{ value: unknown }[]>`
    SELECT value::jsonb AS value FROM app_kv WHERE key = ${MEDIA_HEALTH_KEY}
  `;
  const v = rows[0]?.value;
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as SourceHealth) : {};
}

export async function saveSourceHealth(health: SourceHealth, db: Db = rootSql): Promise<void> {
  await db`
    INSERT INTO app_kv (key, value, updated_at)
    VALUES (${MEDIA_HEALTH_KEY}, ${db.json(health as unknown as Record<string, string>)}, now())
    ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
  `;
}
