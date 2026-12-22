'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'
import { FLASH_MS, firstScore, nextScore } from '@/src/lib/ui/score-flash'

/** A team's score. Flashes briefly whenever it changes, and starts over if it changes again mid-flash. */
export function LiveScore({ value, className }: { value: number | null; className?: string }) {
  const [state, setState] = React.useState(() => firstScore(value))
  const next = nextScore(state, value)
  if (next !== state) setState(next)

  React.useEffect(() => {
    if (state.changes === 0) return
    const id = setTimeout(() => setState((s) => ({ ...s, flashing: false })), FLASH_MS)
    return () => clearTimeout(id)
  }, [state.changes])

  return (
    <span key={next.changes} className={cn(className, next.flashing && 'flash')}>
      {value ?? '—'}
    </span>
  )
}
