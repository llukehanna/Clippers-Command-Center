'use client'

import * as React from 'react'
import { LatencyOverlay } from '@/components/live/LatencyOverlay'
import { LiveGame, LiveGameHold, LiveGameSkeleton } from '@/components/live/LiveGame'
import { EmptyState } from '@/components/ui/empty-state'
import { useLiveStream, type LiveStream } from '@/hooks/useLiveStream'
import { useNow } from '@/hooks/useNow'
import { homeLiveView } from '@/src/lib/ui/live'
import { inClockWindow, type ClockWindowSpec } from '@/src/lib/ui/clock'

interface HomeLiveProps {
  /** When each coming game is on, from the schedule (liveWindow). */
  windows: ClockWindowSpec[]
  /** The next game, shown when none is on. */
  next: React.ReactNode
  /** The season so far: beside the next game, or under the live one. */
  season: React.ReactNode
}

/**
 * The top of Home: the full live view while a Clippers game is on (and for the
 * half hour the feed keeps a finished one up), otherwise the next game.
 */
export function HomeLive(props: HomeLiveProps) {
  const stream = useLiveStream()
  const now = useNow(30_000)?.getTime() ?? null
  const expected = now !== null && props.windows.some((w) => inClockWindow(w, now))
  return (
    <>
      <HomeTop {...props} stream={stream} expected={expected} />
      <LatencyOverlay sample={stream.latency} />
    </>
  )
}

/** HomeLive for a given feed (the dev fixture renders it directly). */
export function HomeTop({
  stream: { data, error, source, spoiler },
  expected,
  next,
  season,
}: Omit<HomeLiveProps, 'windows'> & { stream: Pick<LiveStream, 'data' | 'error'> & Partial<LiveStream>; expected: boolean }) {
  const view = homeLiveView({ data, error, holding: spoiler?.holding ?? false, expected })
  if (view === 'next') {
    return (
      <section className="enter grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)] lg:gap-[18px]" style={{ ['--i' as string]: 0 }}>
        {next}
        {season}
      </section>
    )
  }
  return (
    <>
      {view === 'game' && data && <LiveGame data={data} source={source} spoiler={spoiler} />}
      {view === 'holding' && spoiler && <LiveGameHold spoiler={spoiler} />}
      {view === 'loading' && <LiveGameSkeleton />}
      {view === 'error' && (
        <EmptyState title="Live data isn't responding" body="Retrying automatically. The score appears here as soon as the feed is back." />
      )}
      {season}
    </>
  )
}
