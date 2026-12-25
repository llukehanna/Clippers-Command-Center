// Server-side data access for pages. Pages ask for the same paths the API
// routes serve, but the request is dispatched straight to the route's data
// loader (src/lib/data/*) — no HTTP hop, no dependency on NEXT_PUBLIC_BASE_URL.
// Returns null on any non-2xx result so pages can render a designed error state.
//
// Results are cached for DATA_TTL_SECONDS (keyed by path) so tab switches
// render from memory instead of re-running the same queries: the underlying
// data only changes when the pipeline syncs. Home's live view does not use this
// module — it polls /api/live on its own cadence.

import { cache } from 'react'
import { unstable_cache } from 'next/cache'
import { PHASE_PRODUCTION_BUILD } from 'next/constants'
import { loadPath } from '@/src/lib/data/routes'

const DATA_TTL_SECONDS = 60

class LoaderError extends Error {}

/** Runs the matching loader; throws on non-2xx so failures are never cached. */
async function load(path: string): Promise<unknown> {
  const result = await loadPath(path)
  if (result.status < 200 || result.status >= 300) throw new LoaderError(`${path} → ${result.status}`)
  return result.body
}

// Next's data cache (works under `next start`/dev). On the Cloudflare Worker
// it is a no-op: the incremental cache there is read-only (open-next.config.ts),
// so the memory layer below does the caching in production.
const cachedLoad = unstable_cache(load, ['ccc-get-json'], { revalidate: DATA_TTL_SECONDS, tags: ['ccc-data'] })

// Per-isolate memory cache of *resolved* results. A Worker isolate serves many
// requests, so a tab switch or a second visit to a game skips the database.
// Only settled values are shared: a pending promise from one request must not
// be awaited by another on Workers (cross-request promises can hang).
const MEMO_MAX = 400
const memo = new Map<string, { at: number; value: unknown }>()

function remember(path: string, value: unknown) {
  if (memo.size >= MEMO_MAX) {
    // Map keeps insertion order: drop the oldest entry.
    const oldest = memo.keys().next().value
    if (oldest !== undefined) memo.delete(oldest)
  }
  memo.set(path, { at: Date.now(), value })
}

/** Test hook: forget everything cached in memory. */
export function clearMemo() {
  memo.clear()
}

// Dedupes within one request (generateMetadata, the page and its image all
// asking for the same path); React clears it between requests.
const loadOnce = cache(async (path: string): Promise<unknown> => {
  const hit = memo.get(path)
  if (hit && Date.now() - hit.at < DATA_TTL_SECONDS * 1000) return hit.value
  const value = await cachedLoad(path)
  remember(path, value)
  return value
})

export async function getJson<T>(path: string): Promise<T | null> {
  // Build time (CI): read through the on-disk payload cache and fail closed —
  // errors propagate so a DB/loader failure fails the build. Imported
  // dynamically so node:fs stays out of the request-time path.
  const prebuildDir = process.env.PREBUILD_CACHE_DIR
  if (prebuildDir) {
    const { loadThrough } = await import('@/src/lib/prebuild/payload-cache')
    const payload = await loadThrough(prebuildDir, path, loadPath)
    return payload.status >= 200 && payload.status < 300 ? (payload.body as T) : null
  }
  // Any other production build fails closed too: a DB error or loader 5xx
  // must fail the build, never bake an error state into a prerendered page.
  // A 4xx is still null (a page's notFound()).
  if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) {
    const result = await loadPath(path)
    if (result.status >= 500) throw new Error(`build: ${path} → ${result.status}`)
    return result.status >= 200 && result.status < 300 ? (result.body as T) : null
  }
  try {
    return (await loadOnce(path)) as T
  } catch (err) {
    if (!(err instanceof LoaderError)) console.error(`[getJson ${path}]`, err)
    return null
  }
}
