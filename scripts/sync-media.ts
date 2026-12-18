// scripts/sync-media.ts
// News + social → media_items, one sync per cron-hub dispatch (hourly, not 08–13 UTC;
// .github/workflows/sync-media.yml).
// Sources: RSS feeds (lib/media/rss.ts FEEDS: ESPN, LA Times, Google News,
// 213Hoops, ClutchPoints by Tomer Azarly, RealGM Wiretap), r/LAClippers hot —
// the public RSS feed by default (no credentials needed; Reddit now gates the
// OAuth API behind its Responsible Builder Policy approval), or the OAuth JSON
// API (adds real score/comment counts) when REDDIT_CLIENT_ID /
// REDDIT_CLIENT_SECRET are set — Bluesky reporter author feeds (pinned by DID,
// kept when the post is about the Clippers per the roster snapshot), and
// Bluesky authenticated search (needs BSKY_HANDLE / BSKY_APP_PASSWORD; skipped
// when unset).
// Filters: sportsbook promo / betting items are dropped (lib/media/promo.ts).
// Health: per-source status is kept in app_kv 'media:source_health' (one read,
// one write per run); a source with no items for 7 days emits a GitHub
// ::warning. One failing source doesn't fail the run; all sources failing
// does. --dry-run fetches and reports without writing and opens no DB connection
// (it still needs DATABASE_URL set: lib/db.ts exits without it).
// Skip: MEDIA_STATE_FILE (restored from the Actions cache by sync-media.yml)
// holds fingerprints of the items recent writes stored, and the roster names.
// When every item this run fetched is among them and the last write is under
// 3 hours old, the run ends without opening a DB connection, so Neon stays
// asleep (lib/media/run-state.ts).
// Writes touch only rows whose values changed.
//
// Run via: npm run sync-media [-- --dry-run]
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { sql } from './lib/db.js';
import { FEEDS, parseFeed } from './lib/media/rss.js';
import { fetchRedditHot, fetchRedditRss, redditToItems, redditRssToItems } from './lib/media/reddit.js';
import { BSKY_AUTHORS, authorFeedToItems, blueskyToItems, fetchAuthorFeed, fetchBlueskyTop } from './lib/media/bluesky.js';
import { dedupeItems, inRetention, MEDIA_RETENTION_DAYS } from './lib/media/normalize.js';
import { clearFeedRanks, loadRosterNames, loadSourceHealth, pruneMedia, saveSourceHealth, upsertMediaItems } from './lib/media/store.js';
import { isPromoItem } from './lib/media/promo.js';
import { buildClippersMatcher } from './lib/media/relevance.js';
import { collectSources, type SourceJob } from './lib/media/collect.js';
import { recordRun, staleSources, staleWarning } from './lib/media/health.js';
import { escapeAnnotation } from './lib/game-night-logic.js';
import { cachedRoster, canSkipWrite, itemHashes, nextRows, parseRunState, type MediaRunState } from './lib/media/run-state.js';

const USER_AGENT = 'ClippersCommandCenter/1.0 (+https://clippers.lukehanna.com)';
const REDDIT_DEFAULT_USER_AGENT = 'web:clippers-command-center:1.0 (by /u/Comfortable-Gift1443)';
const REDDIT_SOURCE = 'r/LAClippers';
const BSKY_SEARCH_SOURCE = 'Bluesky search';
const log = (msg: string) => console.log(`[sync-media] ${msg}`);

async function fetchText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

function readStateFile(file: string | undefined): string | null {
  if (!file || !existsSync(file)) return null;
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const started = new Date();
  const stateFile = process.env.MEDIA_STATE_FILE || undefined;
  const state = parseRunState(readStateFile(stateFile));

  // Roster names for author-feed relevance: the cached copy when recent,
  // else a DB read, made lazily the first time an author feed needs it, so the
  // connection opens after the plain HTTP fetches. A dry run never touches the
  // DB: relevance then uses the team name only.
  const cached = dryRun ? null : cachedRoster(state, started);
  let rosterFromDb: string[] | null = null;
  let matcher: Promise<(text: string) => boolean> | undefined;
  const getMatcher = (): Promise<(text: string) => boolean> => (matcher ??= (async () => {
    let rosterNames: string[] = [];
    if (dryRun) {
      log('dry run: relevance uses the team name only (no DB)');
    } else if (cached) {
      rosterNames = cached;
      log(`roster: ${rosterNames.length} name(s), cached`);
    } else {
      try {
        rosterNames = rosterFromDb = await loadRosterNames();
      } catch (err) {
        log(`roster unavailable (${(err as Error).message}); relevance uses the team name only`);
      }
      log(`roster: ${rosterNames.length} name(s)`);
    }
    return buildClippersMatcher(rosterNames);
  })());

  const jobs: SourceJob[] = FEEDS.map((feed) => ({ source: feed.source, run: async () => parseFeed(await fetchText(feed.url), feed) }));

  const { REDDIT_CLIENT_ID, REDDIT_CLIENT_SECRET, REDDIT_USER_AGENT } = process.env;
  let redditSource: string;
  if (REDDIT_CLIENT_ID && REDDIT_CLIENT_SECRET) {
    redditSource = REDDIT_SOURCE;
    jobs.push({ source: redditSource, run: async () =>
      redditToItems(await fetchRedditHot({ clientId: REDDIT_CLIENT_ID, clientSecret: REDDIT_CLIENT_SECRET, userAgent: REDDIT_USER_AGENT || USER_AGENT })) });
  } else {
    redditSource = `${REDDIT_SOURCE} (rss)`;
    jobs.push({ source: redditSource, run: async () => redditRssToItems(await fetchRedditRss(REDDIT_USER_AGENT || REDDIT_DEFAULT_USER_AGENT)) });
  }

  // Author feeds go last (the roster loads at the first one) and before search so an
  // author item wins dedupe on equal priority.
  for (const a of BSKY_AUTHORS) {
    jobs.push({ source: `Bluesky @${a.handle}`, run: async () => {
      const resp = await fetchAuthorFeed(a);
      return authorFeedToItems(resp, a, await getMatcher());
    } });
  }
  const skipped: string[] = [];
  const { BSKY_HANDLE, BSKY_APP_PASSWORD } = process.env;
  if (BSKY_HANDLE && BSKY_APP_PASSWORD) {
    jobs.push({ source: BSKY_SEARCH_SOURCE, run: async () => blueskyToItems(await fetchBlueskyTop({ handle: BSKY_HANDLE, appPassword: BSKY_APP_PASSWORD })) });
  } else {
    skipped.push(BSKY_SEARCH_SOURCE);
  }

  const { items: collectedAll, results } = await collectSources(jobs, skipped, log);
  const collected = collectedAll.filter((i) => !isPromoItem(i));
  if (collected.length < collectedAll.length) log(`dropped ${collectedAll.length - collected.length} promo/betting item(s)`);
  const okSources = results.filter((r) => r.status === 'ok').length;

  // Nothing new since the last write: leave the database (and Neon) alone.
  const rows = itemHashes(dedupeItems(collected));
  if (!dryRun && okSources > 0 && canSkipWrite(state, rows, started)) {
    log(`all ${rows.length} item(s) already stored (last write ${state!.writtenAt}); skipping the database`);
    await sql.end();
    return;
  }

  // Health is recorded before the all-failed check below, so a total outage is still on record.
  if (!dryRun) {
    try {
      const now = new Date();
      const health = recordRun(await loadSourceHealth(), results, now);
      await saveSourceHealth(health);
      for (const s of staleSources(health, now, undefined, results)) console.log(staleWarning(s));
    } catch (err) {
      console.log(`::warning title=Media health not saved::${escapeAnnotation((err as Error).message)}`);
    }
  }

  // Drop stories older than the retention window (pruneMedia would delete
  // them right after) and clamp future timestamps to now, then de-duplicate.
  const kept = inRetention(collected, new Date());
  if (kept.length < collected.length) log(`dropped ${collected.length - kept.length} item(s) older than ${MEDIA_RETENTION_DAYS} days`);
  const items = dedupeItems(kept);
  log(`${items.length} unique item(s) from ${okSources} source(s)`);
  if (okSources === 0) throw new Error('every source failed');

  if (dryRun) {
    const shown = new Map<string, number>();
    for (const i of items) {
      const n = shown.get(i.source) ?? 0;
      if (n >= 3) continue;
      shown.set(i.source, n + 1);
      log(`  [${i.kind}] ${i.source}${i.author ? ` (${i.author})` : ''}: ${i.title}`);
    }
  } else {
    // A post that fell out of the hot list this run shouldn't keep last
    // run's rank, so clear before upserting this run's ranks — but only when
    // this run actually got Reddit posts back. An empty/failed batch (Reddit
    // down, a block page) must not wipe every stored rank.
    const redditCount = results.find((r) => r.source === redditSource)?.count ?? 0;
    if (redditCount > 0) await clearFeedRanks(REDDIT_SOURCE, items.map((i) => i.dedupKey));
    const written = await upsertMediaItems(items);
    const pruned = await pruneMedia();
    log(`wrote ${written} new or changed row(s), pruned ${pruned}`);
    if (stateFile) {
      // The DB is awake anyway: refresh the cached roster for the next runs
      // (on a failed read, keep the old copy and its age).
      // (A cast: TS can't see getMatcher's closure assign it.)
      let roster = rosterFromDb as string[] | null;
      let rosterAt = new Date().toISOString();
      if (!roster) {
        try {
          roster = await loadRosterNames();
        } catch {
          roster = state?.roster ?? [];
          rosterAt = state?.rosterAt ?? new Date(0).toISOString();
        }
      }
      saveState(stateFile, { rows: nextRows(state, rows), writtenAt: started.toISOString(), roster, rosterAt });
    }
  }
  await sql.end();
}

function saveState(file: string, next: MediaRunState): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next));
    // sync-media.yml saves the file to the Actions cache only after a write.
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'state_saved=true\n');
  } catch (err) {
    log(`state not saved (${(err as Error).message}); the next run writes again`);
  }
}

main().catch(async (err) => {
  console.error('[sync-media] Failed:', err);
  await sql.end({ timeout: 5 }).catch(() => {});
  process.exit(1);
});
