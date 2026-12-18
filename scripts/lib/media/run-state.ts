// scripts/lib/media/run-state.ts
// What the last writing sync-media run stored, kept between runs in the
// Actions cache (sync-media.yml), never in Neon: a run whose fetched items
// match it skips the database entirely, so the hourly dispatch costs no wake
// when nothing new was published. Pure, apart from the hash.
import { createHash } from 'node:crypto';
import type { MediaItemInput } from './types.js';

/** A run with the same items still writes when the last write is older than this, to refresh engagement and ranks. */
export const MEDIA_FORCE_WRITE_MS = 3 * 60 * 60_000;
/** The cached roster names (author-feed relevance) are reused for at most this long. */
export const MEDIA_ROSTER_MAX_AGE_MS = 48 * 60 * 60_000;

export interface MediaRunState {
  /** mediaHash() of the items the last writing run stored. */
  hash: string;
  writtenAt: string;
  roster: string[];
  rosterAt: string;
}

/**
 * Fingerprint of what a run would store, ignoring what changes on its own
 * every hour (engagement, comment counts, Reddit hot-list ranks): those
 * refresh at the next write, at most MEDIA_FORCE_WRITE_MS later.
 */
export function mediaHash(items: MediaItemInput[]): string {
  const rows = items
    .map((i) => [i.dedupKey, i.kind, i.source, i.url, i.title, i.author, i.publishedAt, i.thumbnailUrl, i.embedUrl, i.priority])
    .map((r) => JSON.stringify(r))
    .sort();
  return createHash('sha256').update(rows.join('\n')).digest('hex');
}

/** The stored state, or null for a missing, unreadable or malformed file body. */
export function parseRunState(text: string | null): MediaRunState | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<MediaRunState>;
    if (typeof v.hash !== 'string' || typeof v.writtenAt !== 'string' || typeof v.rosterAt !== 'string') return null;
    if (!Array.isArray(v.roster) || !v.roster.every((n) => typeof n === 'string')) return null;
    if (Number.isNaN(Date.parse(v.writtenAt)) || Number.isNaN(Date.parse(v.rosterAt))) return null;
    return v as MediaRunState;
  } catch {
    return null;
  }
}

/** True when this run's items are what the last write stored, and that write is recent. */
export function canSkipWrite(state: MediaRunState | null, hash: string, now: Date): boolean {
  if (!state || state.hash !== hash) return false;
  const age = now.getTime() - Date.parse(state.writtenAt);
  return age >= 0 && age < MEDIA_FORCE_WRITE_MS;
}

/**
 * Cached roster names when recent enough to reuse, else null (load them from
 * the database). An empty list is a valid answer: no roster snapshot exists.
 */
export function cachedRoster(state: MediaRunState | null, now: Date): string[] | null {
  if (!state) return null;
  const age = now.getTime() - Date.parse(state.rosterAt);
  return age >= 0 && age < MEDIA_ROSTER_MAX_AGE_MS ? state.roster : null;
}
