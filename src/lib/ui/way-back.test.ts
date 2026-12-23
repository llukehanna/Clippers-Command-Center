import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WayBack, WayBackLink } from '@/components/shell/WayBack'
import { cameFromPortfolio, rememberPortfolio } from './way-back'

/** A tab: its storage outlives each page load, and every load has its own referrer. */
function tab() {
  const store = new Map<string, string>()
  const sessionStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
  }
  return {
    load(referrer: string) {
      vi.stubGlobal('document', { referrer })
      vi.stubGlobal('window', { sessionStorage })
      rememberPortfolio()
      return cameFromPortfolio()
    },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('the way back to the portfolio', () => {
  it('shows to a visitor who came from lukehanna.com', () => {
    expect(tab().load('https://lukehanna.com/')).toBe(true)
    expect(tab().load('https://lukehanna.com/work/ccc')).toBe(true)
  })

  it('stays for the tab: later pages, a reload, back from signing in elsewhere', () => {
    const t = tab()
    t.load('https://lukehanna.com/')
    expect(t.load('https://clippers.lukehanna.com/home')).toBe(true)
    expect(t.load('')).toBe(true)
    expect(t.load('https://accounts.google.com/')).toBe(true)
  })

  it.each([
    ['no referrer', ''],
    ['another site', 'https://www.google.com/'],
    ['the app itself', 'https://clippers.lukehanna.com/home'],
    ['a look-alike host', 'https://lukehanna.com.evil.test/'],
    ['a look-alike name', 'http://notlukehanna.com/'],
    ['plain http', 'http://lukehanna.com/'],
    ['another port', 'https://lukehanna.com:8443/'],
    ['the address in a path', 'https://evil.test/https://lukehanna.com/'],
    ['the address as a user name', 'https://lukehanna.com@evil.test/'],
    ['not a URL', 'lukehanna.com'],
  ])('hides for %s', (_, referrer) => {
    expect(tab().load(referrer)).toBe(false)
  })

  it('goes by the referrer alone when session storage throws', () => {
    const window = {
      get sessionStorage(): Storage {
        throw new DOMException('denied', 'SecurityError')
      },
    }
    vi.stubGlobal('window', window)
    vi.stubGlobal('document', { referrer: 'https://lukehanna.com/' })
    expect(() => rememberPortfolio()).not.toThrow()
    expect(cameFromPortfolio()).toBe(true)
    vi.stubGlobal('document', { referrer: '' })
    expect(() => rememberPortfolio()).not.toThrow()
    expect(cameFromPortfolio()).toBe(false)
  })

  it('is never in the server HTML, so a cached page is the same for everyone', () => {
    expect(renderToStaticMarkup(createElement(WayBack))).toBe('')
  })

  it('links to the write-up, in the same tab, under a full name', () => {
    const html = renderToStaticMarkup(createElement(WayBackLink))
    expect(html).toContain('href="https://lukehanna.com/work/ccc"')
    expect(html).toContain('aria-label="Back to Luke Hanna&#x27;s site"')
    expect(html).not.toContain('target=')
  })
})
