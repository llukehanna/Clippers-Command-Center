'use client'

import { useSyncExternalStore } from 'react'
import { cameFromPortfolio, rememberPortfolio } from '@/src/lib/ui/way-back'

const subscribe = () => {
  rememberPortfolio()
  return () => {}
}

/**
 * The way back to Luke Hanna's site, at the start of the top bar, for a visitor
 * who came from it. Added after hydration: the server's HTML never has it.
 */
export function WayBack() {
  const shown = useSyncExternalStore(subscribe, cameFromPortfolio, () => false)
  return shown ? <WayBackLink /> : null
}

export function WayBackLink() {
  return (
    <>
      {/* 44 px to tap; the negative margin keeps the bar's height. */}
      <a
        data-way-back
        href="https://lukehanna.com/work/ccc"
        aria-label="Back to Luke Hanna's site"
        className="-my-1 flex h-11 shrink-0 items-center gap-1.5 whitespace-nowrap text-[13px] font-medium text-mute transition-colors duration-300 hover:text-text"
      >
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M13 8H3M7 4 3 8l4 4" />
        </svg>
        <span className="hidden xl:inline">Luke Hanna</span>
        <span className="xl:hidden">LH</span>
      </a>
      <span aria-hidden className="mx-2.5 h-3.5 w-px shrink-0 bg-mute/40 xl:mx-3" />
    </>
  )
}
