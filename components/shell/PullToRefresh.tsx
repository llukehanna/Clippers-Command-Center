'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { useSWRConfig } from 'swr'
import { cn } from '@/lib/utils'
import { gameIsOn } from '@/src/lib/ui/live'
import { pullIntent, pullProgress } from '@/src/lib/ui/pull'
import type { LivePayload } from '@/src/lib/ui/types'

/** Keep the spinner up at least this long, so a fast refresh still reads as one. */
const MIN_SPIN_MS = 600
/** Give up waiting on slow data (the page's own retries carry on). */
const MAX_WAIT_MS = 10_000

const RING = 2 * Math.PI * 8

/** A touch here belongs to something else: the tab bar, a dialog, or a list scrolled down inside the page. */
function ownsTouch(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('[data-tabbar], [role="dialog"]')) return true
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
  const busy = loading || routing
  const busyRef = useRef(false)
  useEffect(() => {
    busyRef.current = busy
  }, [busy])

  useEffect(() => {
    // Only iOS has navigator.standalone; true means opened from the home screen.
    if ((navigator as { standalone?: boolean }).standalone !== true) return
    let start: { id: number; x: number; y: number } | null = null
    let pulling = false
    let dy = 0

    const refresh = async () => {
      setLoading(true)
      startTransition(() => router.refresh())
      // /api/live reads the database, so only ask it again while a game is on.
      const live = gameIsOn(cache.get('/api/live')?.data as LivePayload | undefined)
      const data = mutate((key) => typeof key === 'string' && (key !== '/api/live' || live))
      const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))
      await Promise.all([wait(MIN_SPIN_MS), Promise.race([data.catch(() => undefined), wait(MAX_WAIT_MS)])])
      setLoading(false)
    }
    const reset = () => {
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
    }
    const onMove = (e: TouchEvent) => {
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
    const passive = { passive: true }
    document.addEventListener('touchstart', onStart, passive)
    document.addEventListener('touchmove', onMove, passive)
    document.addEventListener('touchend', onEnd, passive)
    document.addEventListener('touchcancel', reset, passive)
    return () => {
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchmove', onMove)
      document.removeEventListener('touchend', onEnd)
      document.removeEventListener('touchcancel', reset)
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
        className={cn('glass-bar grid h-10 w-10 place-items-center rounded-full', progress === 0 && 'transition-[transform,opacity] duration-300 ease-premium')}
        style={{ opacity: busy ? 1 : progress, transform: `translateY(${y}px) scale(${busy ? 1 : 0.7 + progress * 0.3})` }}
      >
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
      </span>
      {busy && <span className="sr-only">Refreshing</span>}
    </div>
  )
}
