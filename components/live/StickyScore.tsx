'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'
import { TeamLogo } from '@/components/ui/team-mark'
import { StatusDot } from '@/components/ui/status-dot'
import { gameMomentLabel } from '@/src/lib/ui/live'
import { LiveScore } from '@/components/game/LiveScore'
import type { ScoreSide } from '@/components/game/Scoreboard'

/**
 * Slim score bar that slides in under the top bar once the main scoreboard
 * (the sentinel) scrolls out of view. Centered on phones; score left and
 * clock right on wider screens.
 */
export function StickyScore({
  sentinel,
  lac,
  opp,
  period,
  clock,
  delayed,
  final = false,
}: {
  sentinel: React.RefObject<HTMLElement | null>
  lac: ScoreSide
  opp: ScoreSide
  period: number | null
  clock: string | null
  delayed: boolean
  final?: boolean
}) {
  const [visible, setVisible] = React.useState(false)
  const [top, setTop] = React.useState(0)

  React.useEffect(() => {
    const el = sentinel.current
    if (!el) return
    const header = document.querySelector('[data-topbar]')
    const measure = () => setTop(header?.getBoundingClientRect().height ?? 0)
    measure()
    window.addEventListener('resize', measure)
    const io = new IntersectionObserver(([entry]) => setVisible(!entry.isIntersecting && entry.boundingClientRect.top < 0), {
      threshold: 0,
    })
    io.observe(el)
    return () => {
      io.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [sentinel])

  return (
    <div
      aria-hidden={!visible}
      className={cn(
        'fixed inset-x-0 z-30 px-2 pt-2 transition-[transform,opacity] duration-500 ease-premium sm:px-[14px]',
        visible ? 'translate-y-0 opacity-100' : 'pointer-events-none -translate-y-3 opacity-0',
      )}
      style={{ top }}
    >
      <div className="glass-bar mx-auto flex max-w-[1320px] items-center justify-center gap-5 rounded-full px-4 py-2 sm:justify-between sm:gap-4 sm:px-5">
        {/* The scoreboard's 24px glow is too thin to see around digits this small. */}
        <div className="flex items-center gap-4 tabular-nums [--flash-blur:7px] [--flash-color:#7fb6ec]">
          <span className="flex items-center gap-2 text-[15px] font-semibold">
            <TeamLogo abbr={lac.abbr} size="xs" /> <LiveScore value={lac.score} />
          </span>
          <span className="text-dim">–</span>
          <span className="flex items-center gap-2 text-[15px] font-semibold">
            <LiveScore value={opp.score} /> <TeamLogo abbr={opp.abbr} size="xs" />
          </span>
        </div>
        <span className="flex items-center gap-2 font-mono text-[12px] text-mute tabular-nums">
          {final ? (
            'Final'
          ) : (
            <>
              <StatusDot tone={delayed ? 'warn' : 'live'} />
              {gameMomentLabel(period, clock)}
            </>
          )}
        </span>
      </div>
    </div>
  )
}
