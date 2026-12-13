// scripts/lib/media/health.ts
// Per-source health for sync-media, stored under one app_kv key. Pure.
import { escapeAnnotation } from '../game-night-logic.js';

export const MEDIA_HEALTH_KEY = 'media:source_health';
export const STALE_DAYS = 7;

export type SourceStatus = 'ok' | 'error' | 'skipped';
export interface SourceResult { source: string; status: SourceStatus; count: number; error: string | null }
export interface SourceHealthEntry {
  firstSeenAt: string;
  lastRunAt: string;
  lastStatus: 'ok' | 'error';
  lastCount: number;
  lastError: string | null;
  lastOkAt: string | null;
  lastItemsAt: string | null;
}
export type SourceHealth = Record<string, SourceHealthEntry>;

const DAY_MS = 86_400_000;

/** Only sources in `results` survive; a skipped source keeps its previous entry (or none). */
export function recordRun(prev: SourceHealth, results: SourceResult[], now: Date): SourceHealth {
  const at = now.toISOString();
  const next: SourceHealth = {};
  for (const r of results) {
    const old = prev[r.source];
    if (r.status === 'skipped') {
      if (old) next[r.source] = old;
      continue;
    }
    const ok = r.status === 'ok';
    next[r.source] = {
      firstSeenAt: old?.firstSeenAt ?? at,
      lastRunAt: at,
      lastStatus: ok ? 'ok' : 'error',
      lastCount: r.count,
      lastError: ok ? null : r.error,
      lastOkAt: ok ? at : old?.lastOkAt ?? null,
      lastItemsAt: ok && r.count > 0 ? at : old?.lastItemsAt ?? null,
    };
  }
  return next;
}

/** With `results`, only sources that ran this time (ok/error) can warn; a deliberately skipped source stays quiet. */
export function staleSources(health: SourceHealth, now: Date, days = STALE_DAYS, results?: SourceResult[]): Array<{ source: string; days: number; lastError: string | null }> {
  const ran = results ? new Set(results.filter((r) => r.status !== 'skipped').map((r) => r.source)) : null;
  const out: Array<{ source: string; days: number; lastError: string | null }> = [];
  for (const [source, e] of Object.entries(health)) {
    if (ran && !ran.has(source)) continue;
    const since = Date.parse(e.lastItemsAt ?? e.firstSeenAt);
    if (Number.isNaN(since)) continue;
    const elapsed = (now.getTime() - since) / DAY_MS;
    if (elapsed >= days) out.push({ source, days: Math.floor(elapsed), lastError: e.lastError });
  }
  return out;
}

export function staleWarning(s: { source: string; days: number; lastError: string | null }): string {
  return `::warning title=Media source quiet::${escapeAnnotation(`${s.source}: no items for ${s.days} days${s.lastError ? ` (last error: ${s.lastError})` : ''}`)}`;
}
