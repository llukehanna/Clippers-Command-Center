// scripts/lib/media/run-state.ts
// What the last writing sync-media run stored, kept between runs in the
// Actions cache (sync-media.yml), never in Neon: a run whose fetched items
// were all stored already skips the database entirely, so the hourly dispatch costs no wake
// when nothing new was published. Pure, apart from hashing.
import { createHash } from 'node:crypto';
import type { MediaItemInput } from './types.js';

/** A run with the same items still writes when the last write is older than this, to refresh engagement and ranks. */
export const MEDIA_FORCE_WRITE_MS = 3 * 60 * 60_000;
/** The cached roster names (author-feed relevance) are reused for at most this long. */
export const MEDIA_ROSTER_MAX_AGE_MS = 48 * 60 * 60_000;

/** Most item fingerprints a state keeps (a run fetches ~200). */
export const MEDIA_STATE_MAX_ROWS = 2000;

export interface MediaRunState {
  /** itemHashes() of what the writes since the last forced one stored, newest first. */
  rows: string[];
  writtenAt: string;
  roster: string[];
  rosterAt: string;
}

/**
 * One short fingerprint per item of what a run would store, ignoring what
 * changes on its own every hour (engagement, comment counts, Reddit hot-list
 * ranks): those refresh at the next write, at most MEDIA_FORCE_WRITE_MS later.
 */
export function itemHashes(items: MediaItemInput[]): string[] {
  return items.map((i) => createHash('sha256')
    .update(JSON.stringify([i.dedupKey, i.kind, i.source, i.url, i.title, i.author, i.publishedAt, i.thumbnailUrl, i.embedUrl, i.priority]))
    .digest('hex').slice(0, 16));
}

/** The fingerprints to keep after a write: this run's, then earlier ones, capped. */
export function nextRows(prev: MediaRunState | null, rows: string[]): string[] {
  return [...new Set([...rows, ...(prev?.rows ?? [])])].slice(0, MEDIA_STATE_MAX_ROWS);
}

/** The stored state, or null for a missing, unreadable or malformed file body. */
export function parseRunState(text: string | null): MediaRunState | null {
  if (!text) return null;
  try {
    const v = JSON.parse(text) as Partial<MediaRunState>;
    if (!Array.isArray(v.rows) || !v.rows.every((r) => typeof r === 'string')) return null;
    if (typeof v.writtenAt !== 'string' || typeof v.rosterAt !== 'string') return null;
    if (!Array.isArray(v.roster) || !v.roster.every((n) => typeof n === 'string')) return null;
    if (Number.isNaN(Date.parse(v.writtenAt)) || Number.isNaN(Date.parse(v.rosterAt))) return null;
    return v as MediaRunState;
  } catch {
    return null;
  }
}

/**
 * True when every item this run fetched is one a recent write already stored
 * unchanged. Items that dropped out of a feed (a search's top 50, Reddit's
 * hot list) need no write: the stored rows stay until pruned.
 */
export function canSkipWrite(state: MediaRunState | null, rows: string[], now: Date): boolean {
  if (!state) return false;
  const age = now.getTime() - Date.parse(state.writtenAt);
  if (!(age >= 0 && age < MEDIA_FORCE_WRITE_MS)) return false;
  const stored = new Set(state.rows);
  return rows.every((r) => stored.has(r));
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
