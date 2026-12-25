'use client'

import * as React from 'react'
import useSWR from 'swr'
import { livePollInterval } from '@/src/lib/live-utils'
import { finishedGameOf, liveWindowOpen } from '@/src/lib/live-window'
import { clientDataUrl } from '@/src/lib/ui/client-data'
import type { HomePayload, LivePayload } from '@/src/lib/ui/types'
import { useNow } from '@/hooks/useNow'

/** Shape returned by the /api/live endpoint */
export type LiveDashboardPayload = LivePayload

const FETCH_TIMEOUT_MS = 15_000

// When each payload reached this device (device clock), recorded by the
// fetcher: render code can't read the clock, and /live's spoiler sync needs to
// know when a payload arrived, not when the page next re-rendered. Keyed by
// the payload object, which SWR keeps (and hands to every reader) as long as
// the data is unchanged, so a stamp never changes once set.
const receivedAt = new WeakMap<LivePayload, number>()

/** When `payload` reached this device (ms, device clock); undefined if it didn't come from the fetcher. */
export function payloadReceivedAt(payload: LivePayload): number | undefined {
  return receivedAt.get(payload)
}

// Games this browser has seen end (a final payload, or NO_ACTIVE_GAME's
// finished_game_id), kept in localStorage so every tab and later page load
// stops polling /api/live for them: after the buzzer nothing changes, and
// each poll that reaches the database keeps Neon awake.
const FINISHED_KEY = 'ccc:live-finished'
const MAX_FINISHED = 5
const finishedListeners = new Set<() => void>()

function readFinishedRaw(): string {
  try {
    return window.localStorage.getItem(FINISHED_KEY) ?? ''
  } catch {
    return ''
  }
}

function parseFinished(raw: string): ReadonlySet<string> {
  try {
    const v: unknown = raw ? JSON.parse(raw) : []
    return new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  } catch {
    return new Set()
  }
}

function markFinished(gameId: string): void {
  const ids = [...parseFinished(readFinishedRaw())]
  if (ids.includes(gameId)) return
  try {
    window.localStorage.setItem(FINISHED_KEY, JSON.stringify([...ids, gameId].slice(-MAX_FINISHED)))
  } catch {
    // Private mode or blocked storage: this tab still stops (the payload itself is final).
  }
  for (const l of finishedListeners) l()
}

function subscribeFinished(listener: () => void): () => void {
  finishedListeners.add(listener)
  const onStorage = (e: StorageEvent) => {
    if (e.key === FINISHED_KEY) listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    finishedListeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

function useFinishedGames(): ReadonlySet<string> {
  const raw = React.useSyncExternalStore(subscribeFinished, readFinishedRaw, () => '')
  return React.useMemo(() => parseFinished(raw), [raw])
}

// Abort hung requests so the page can't sit on its loading skeleton forever.
const fetcher = (url: string): Promise<LivePayload> =>
  fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json() as Promise<LivePayload>
    })
    .then((payload) => {
      if (payload && typeof payload === 'object') {
        receivedAt.set(payload, Date.now())
        const over = finishedGameOf(payload)
        if (over) markFinished(over)
      }
      return payload
    })

export interface UseLiveDataOptions {
  /**
   * Which polling budget to follow (src/lib/live-utils.ts, spec §6.2):
   * - 'chip' (default): a flat 30 s while LIVE/DATA_DELAYED. Every page mounts
   *   the TopBar, so this is what keeps the site's Vercel request volume from
   *   scaling with page views.
   * - 'cadence': follows the game-night runner's adaptive cadence (2–30 s by
   *   game phase, clamped to ≥ 4 s). Only the /live page — the one place a fan
   *   is actually watching live — opts into this.
   */
  follow?: 'cadence' | 'chip'
  /**
   * What to do when the prebuilt schedule says no Clippers game is near
   * (src/lib/live-window.ts): 'skip' (default) never requests /api/live — the
   * TopBar and tab bar chip, on every page; 'once' requests it once and then
   * stops polling — the /live page, which renders from that first payload.
   * Each /api/live render queries the database, and every query wakes Neon
   * for at least 5 minutes of billed compute.
   */
  whenNoGameNear?: 'skip' | 'once'
}

// The prebuilt schedule: a static asset in production (no Worker, no DB).
const fetchHome = (path: string): Promise<HomePayload> =>
  fetch(clientDataUrl(path), { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json() as Promise<HomePayload>
  })

/**
 * Whether a game could be live now, from the prebuilt schedule: `near`
 * counts every scheduled game, `open` leaves out games this browser has seen
 * end. Each is true or false, null until the schedule (and the clock, after
 * mount) are known. If the schedule can't load, assume a game is near and
 * poll as before.
 */
function useGameNear(): { near: boolean | null; open: boolean | null } {
  const { data: home, error } = useSWR<HomePayload>('/api/home', fetchHome, {
    revalidateOnFocus: false,
    revalidateIfStale: false,
    dedupingInterval: 60 * 60_000,
  })
  const now = useNow(60_000)
  const finished = useFinishedGames()
  // A failed refetch keeps the schedule already loaded, so go by that.
  if (error && !home) return { near: true, open: true }
  if (!home || !now) return { near: null, open: null }
  const games = [home.next_game, ...(home.upcoming_schedule ?? [])]
  return { near: liveWindowOpen(games, now.getTime()), open: liveWindowOpen(games, now.getTime(), finished) }
}

/**
 * Shared live feed — the TopBar and the Live page read the same SWR key, but
 * each hook instance keeps its own refresh timer (SWR schedules polling per
 * hook, not per key), so the TopBar's slower 'chip' cadence never throttles
 * the /live page's 'cadence' polling, or vice versa — see live-utils.test.ts
 * and the Live v2 plan 1 report for the SWR internals this relies on.
 * SWR pauses polling while the tab is hidden and refetches on focus.
 */
export function useLiveData(options: UseLiveDataOptions = {}) {
  const follow = options.follow ?? 'chip'
  const whenNoGameNear = options.whenNoGameNear ?? 'skip'
  const { near, open } = useGameNear()
  // No game near, or the near game is over: no polling (the window reopens on
  // its own; useGameNear re-renders every minute). A payload that shows a game
  // in progress still polls; a final or "no game" one doesn't.
  const quiet = open === false
  // Stable identity: SWR's polling effect depends on `refreshInterval` and
  // clears/re-arms its timer whenever it changes, so an inline arrow would
  // reset the countdown on every render (and /live re-renders every 5 s).
  const refreshInterval = React.useCallback(
    (d?: LivePayload) =>
      quiet && (!d || d.state === 'NO_ACTIVE_GAME' || d.game?.status === 'final') ? 0 : livePollInterval(d, follow),
    [follow, quiet]
  )
  const skip = whenNoGameNear === 'skip' && near !== true
  return useSWR<LivePayload>(skip ? null : '/api/live', fetcher, {
    refreshInterval,
    revalidateOnFocus: !quiet,
    dedupingInterval: 2_000,
  })
}
