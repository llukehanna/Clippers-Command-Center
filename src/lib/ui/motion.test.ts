import { readFileSync } from 'node:fs'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CoachTimeline } from '@/components/franchise/CoachTimeline'
import { Receipts } from '@/components/insights/kit/Receipts'
import type { Tenure } from '@/src/lib/franchise/tenures'
import type { ReceiptTable } from '@/src/lib/insights/receipts'
import { scrollBehavior } from './motion'

const read = (file: string) => readFileSync(path.resolve(__dirname, '../../..', file), 'utf8')

afterEach(() => vi.unstubAllGlobals())

describe('reduced motion', () => {
  it('turns page transitions off: the universal selector does not reach view-transition pseudo-elements', () => {
    const css = read('app/globals.css')
    const block = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(block).toMatch(
      /::view-transition-group\(\*\),\s*::view-transition-old\(\*\),\s*::view-transition-new\(\*\)\s*\{\s*animation: none !important;/,
    )
  })

  it('jumps instead of scrolling smoothly', () => {
    vi.stubGlobal('window', { matchMedia: (query: string) => ({ matches: query === '(prefers-reduced-motion: reduce)' }) })
    expect(scrollBehavior()).toBe('auto')
    vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) })
    expect(scrollBehavior()).toBe('smooth')
  })

  it('is asked by the phone tab bar before it scrolls to the top', () => {
    const source = read('components/shell/MobileTabBar.tsx')
    expect(source).toContain('behavior: scrollBehavior()')
    expect(source).not.toContain("behavior: 'smooth'")
  })
})

/** The opening tag of the element the nth toggle controls. */
function controlled(html: string, n = 0): string {
  const id = [...html.matchAll(/aria-controls="([^"]+)"/g)][n][1]
  const at = html.indexOf(` id="${id}"`)
  return html.slice(html.lastIndexOf('<', at), html.indexOf('>', at) + 1)
}

describe('expanders', () => {
  it('keeps closed receipts in the page but inert, so they can slide open', () => {
    const table: ReceiptTable = {
      columns: [{ key: 'g', label: 'Game', numeric: false }],
      rows: [{ me: false, cells: ['Opener'] }],
      source: 'Box scores',
    }
    const html = renderToStaticMarkup(createElement(Receipts, { table }))
    expect(html).toContain('Opener')
    expect(controlled(html)).toContain('inert=""')
    expect(controlled(html)).toContain('grid-rows-[0fr]')
    expect(controlled(html)).not.toContain('hidden=""')
  })

  it('opens the two newest coaches and leaves the rest inert', () => {
    const tenure = (n: number) =>
      ({
        key: `t${n}`,
        coach: { person_key: `c${n}`, name: `Coach ${n}` },
        first: 2020 - n,
        last: 2020 - n,
        wins: 41,
        losses: 41,
        playoffWins: null,
        playoffLosses: null,
        seasons: [{ season_id: 2020 - n, ordinal: 1, wins: 41, losses: 41, playoff_wins: null, playoff_losses: null, note: null }],
      }) as unknown as Tenure
    const html = renderToStaticMarkup(createElement(CoachTimeline, { tenures: [0, 1, 2].map(tenure), currentSeason: 2026 }))
    expect([0, 1, 2].map((i) => controlled(html, i).includes('inert=""'))).toEqual([false, false, true])
  })
})
