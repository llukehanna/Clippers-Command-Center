// scripts/lib/media/collect.ts
// Runs source jobs one after another; one failing source never stops the rest.
import type { SourceResult } from './health.js';
import type { MediaItemInput } from './types.js';

export interface SourceJob { source: string; run: () => Promise<MediaItemInput[]> }

export async function collectSources(
  jobs: SourceJob[],
  skipped: string[],
  log: (m: string) => void,
): Promise<{ items: MediaItemInput[]; results: SourceResult[] }> {
  const items: MediaItemInput[] = [];
  const results: SourceResult[] = [];
  for (const job of jobs) {
    try {
      const got = await job.run();
      items.push(...got);
      results.push({ source: job.source, status: 'ok', count: got.length, error: null });
      log(`${job.source}: ${got.length} item(s)`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      results.push({ source: job.source, status: 'error', count: 0, error: message });
      log(`${job.source}: FAILED (${message})`);
    }
  }
  for (const source of skipped) {
    results.push({ source, status: 'skipped', count: 0, error: null });
    log(`${source}: skipped`);
  }
  return { items, results };
}
