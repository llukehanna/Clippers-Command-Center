import { describe, expect, it } from 'vitest'
import { CANONICAL_ORIGIN, hostRedirect, isExemptPath } from './canonical-host'

const at = (href: string) => hostRedirect(new URL(href))

describe('hostRedirect', () => {
  it('sends the ccc alias to the new canonical host, path and query kept', () => {
    expect(at('https://ccc.lukeghanna.com/history/season/2019?x=1')).toBe('https://clippers.lukehanna.com/history/season/2019?x=1')
    expect(at('https://ccc.lukeghanna.com/')).toBe('https://clippers.lukehanna.com/')
  })

  it('never redirects the canonical host (no loop against the zone rule)', () => {
    expect(new URL(CANONICAL_ORIGIN).hostname).toBe('clippers.lukehanna.com')
    expect(at('https://clippers.lukehanna.com/')).toBeNull()
    expect(at('https://clippers.lukehanna.com/home')).toBeNull()
    expect(at('https://clippers.lukehanna.com/sw.js')).toBeNull()
  })

  it('serves the old main host as-is; the zone rule owns that redirect', () => {
    expect(at('https://clippers.lukeghanna.com/home')).toBeNull()
    expect(at('https://clippers.lukeghanna.com/schedule.ics')).toBeNull()
  })

  it('leaves /__move/* and /sw.js on old hosts alone', () => {
    expect(at('https://ccc.lukeghanna.com/sw.js')).toBeNull()
    expect(at('https://ccc.lukeghanna.com/__move/export')).toBeNull()
    expect(at('https://clippers.lukeghanna.com/__move/export')).toBeNull()
  })

  it('does not redirect to an old host from anywhere', () => {
    for (const href of ['https://ccc.lukeghanna.com/a', 'https://clippers.lukeghanna.com/a', 'https://clippers.lukehanna.com/a']) {
      const to = at(href)
      if (to) expect(new URL(to).hostname).toBe('clippers.lukehanna.com')
    }
  })
})

describe('isExemptPath', () => {
  it('matches only /sw.js and the /__move prefix', () => {
    expect(isExemptPath('/sw.js')).toBe(true)
    expect(isExemptPath('/__move')).toBe(true)
    expect(isExemptPath('/__move/x')).toBe(true)
    expect(isExemptPath('/__movers')).toBe(false)
    expect(isExemptPath('/sw.json')).toBe(false)
    expect(isExemptPath('/')).toBe(false)
  })
})
