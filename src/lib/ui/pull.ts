// Pull-to-refresh rules (components/shell/PullToRefresh.tsx).

import { gameIsOn } from './live'
import type { LivePayload } from './types'

/** Finger travel (px) before a touch counts as a pull. */
export const PULL_SLOP = 10
/** Finger travel (px) that arms a refresh. */
export const PULL_ARM = 130

/** What a touch that began at the top of the page is doing so far. */
export function pullIntent(dx: number, dy: number): 'undecided' | 'pull' | 'other' {
  if (Math.hypot(dx, dy) < PULL_SLOP) return 'undecided'
  return dy > 0 && dy > Math.abs(dx) * 1.5 ? 'pull' : 'other'
}

/** 0 (not pulled) to 1 (letting go refreshes). */
export function pullProgress(dy: number): number {
  return Math.min(1, Math.max(0, (dy - PULL_SLOP) / (PULL_ARM - PULL_SLOP)))
}

/**
 * Whether a pull should ask /api/live again. It reads the database, so only
 * when live data matters: a game is on or about to start, or the last request
 * failed and left nothing to show.
 */
export function pullsLive(entry: { data?: LivePayload; error?: unknown } | undefined): boolean {
  if (!entry) return false
  if (!entry.data) return entry.error != null
  return gameIsOn(entry.data) || entry.data.upcoming != null
}
