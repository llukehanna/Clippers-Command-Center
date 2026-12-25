'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { useSWRConfig } from 'swr'
import { cn } from '@/lib/utils'
import { pullIntent, pullProgress, pullsLive } from '@/src/lib/ui/pull'
import type { LivePayload } from '@/src/lib/ui/types'

/** Keep the spinner up at least this long, so a fast refresh still reads as one. */
const MIN_SPIN_MS = 600
/** Give up waiting on slow data (the page's own retries carry on). */
const MAX_WAIT_MS = 10_000

/** How long to wait for proof of a connection, and how long to say there is none. */
const PROBE_MS = 5_000
const OFFLINE_MS = 2_000

const RING = 2 * Math.PI * 8

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))

/**
 * Whether the site answers. Refreshing without a connection would send the
 * whole app to the browser's error page: that is Next's fallback when a page
 * fetch fails. A small static file, so it costs no Worker request.
 */
const online = () =>
  fetch('/favicon.ico', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(PROBE_MS) }).then(
    (r) => r.ok,
    () => false,
  )

/** A touch here belongs to something else: the tab bar, a dialog, or a list scrolled down inside the page. */
function ownsTouch(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('[data-tabbar], [role="dialog"], [cmdk-overlay]')) return true
  for (let el: Element | null = target; el && el !== document.body; el = el.parentElement) if (el.scrollTop > 0) return true
  return false
}

/**
 * Pull down at the top of a page to refresh it, in the app installed to an
 * iPhone or iPad home screen. Every other place already has its own: Safari,
 * and Chrome on Android in a tab or installed. The page's own rubber-banding
 * supplies the pull; this only watches the finger and draws the indicator.
 */
export function PullToRefresh() {
  const router = useRouter()
  const { cache, mutate } = useSWRConfig()
  const [progress, setProgress] = useState(0)
  const [loading, setLoading] = useState(false)
  const [routing, startTransition] = useTransition()
  const [offline, setOffline] = useState(false)
  const busy = loading || routing || offline
  const busyRef = useRef(false)
  useEffect(() => {
    busyRef.current = busy
  }, [busy])

  useEffect(() => {
    // Only iOS has navigator.standalone; true means opened from the home screen.
    if ((navigator as { standalone?: boolean }).standalone !== true) return
    const passive = { passive: true }
    let start: { id: number; x: number; y: number } | null = null
    let pulling = false
    let dy = 0

    const refresh = async () => {
      setLoading(true)
      if (!(await online())) {
        setLoading(false)
        setOffline(true)
        await wait(OFFLINE_MS)
        setOffline(false)
        return
      }
      startTransition(() => router.refresh())
      const live = pullsLive(cache.get('/api/live') as { data?: LivePayload; error?: unknown } | undefined)
      const data = mutate((key) => typeof key === 'string' && (key !== '/api/live' || live))
      await Promise.all([wait(MIN_SPIN_MS), Promise.race([data.catch(() => undefined), wait(MAX_WAIT_MS)])])
      setLoading(false)
    }
    // The rest of the touch goes to the element it began on, even once a
    // re-render has removed that from the page, so listen there.
    let target: EventTarget | null = null
    const reset = () => {
      target?.removeEventListener('touchmove', onMove)
      target?.removeEventListener('touchend', onEnd)
      target?.removeEventListener('touchcancel', reset)
      target = null
      start = null
      pulling = false
      dy = 0
      setProgress(0)
    }
    const onStart = (e: TouchEvent) => {
      if (start) return reset() // a second finger: a pinch, not a pull
      const t = e.touches[0]
      if (busyRef.current || e.touches.length !== 1 || window.scrollY > 0 || ownsTouch(e.target)) return
      start = { id: t.identifier, x: t.clientX, y: t.clientY }
      target = e.target
      target?.addEventListener('touchmove', onMove, passive)
      target?.addEventListener('touchend', onEnd, passive)
      target?.addEventListener('touchcancel', reset, passive)
    }
    const onMove = (event: Event) => {
      const e = event as TouchEvent
      const t = start && [...e.touches].find((x) => x.identifier === start?.id)
      if (!start || !t) return
      dy = t.clientY - start.y
      if (!pulling) {
        const intent = pullIntent(t.clientX - start.x, dy)
        if (intent === 'other') return reset()
        pulling = intent === 'pull'
      }
      if (pulling) setProgress(pullProgress(dy))
    }
    const onEnd = () => {
      if (!start) return
      const go = pulling && pullProgress(dy) === 1
      reset()
      if (go) void refresh()
    }
    document.addEventListener('touchstart', onStart, passive)
    return () => {
      document.removeEventListener('touchstart', onStart)
      reset()
    }
  }, [router, cache, mutate])

  const armed = progress === 1
  // The top bar is pulled down with the page, so the pull fills the gap it
  // leaves. Letting go returns the bar, and the spinner drops out beneath it.
  const y = busy ? 68 : 4 + progress * 10
  return (
    <div role="status" className="pointer-events-none fixed inset-x-0 top-[env(safe-area-inset-top,0px)] z-30 flex justify-center">
      <span
        aria-hidden
        className={cn('glass-bar grid h-10 min-w-10 place-items-center rounded-full', offline && 'px-4', progress === 0 && 'transition-[transform,opacity] duration-300 ease-premium')}
        style={{ opacity: busy ? 1 : progress, transform: `translateY(${y}px) scale(${busy ? 1 : 0.7 + progress * 0.3})` }}
      >
        {offline ? (
          <span className="text-[13px] text-mute">No connection</span>
        ) : (
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" className={cn('-rotate-90', busy && 'animate-spin')}>
            <circle cx="10" cy="10" r="8" stroke="currentColor" strokeWidth="2" className="text-white/10" />
            <circle
              cx="10"
              cy="10"
              r="8"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={RING}
              strokeDashoffset={RING * (1 - (busy ? 0.3 : progress))}
              className={armed || busy ? 'text-pacific' : 'text-mute'}
            />
          </svg>
        )}
      </span>
      {busy && <span className="sr-only">{offline ? 'No connection' : 'Refreshing'}</span>}
    </div>
  )
}
