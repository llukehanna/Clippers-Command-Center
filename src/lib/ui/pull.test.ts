import { describe, expect, it } from 'vitest'
import { PULL_ARM, PULL_SLOP, pullIntent, pullProgress, pullsLive } from './pull'
import type { LivePayload } from './types'

describe('pullIntent', () => {
  it('waits until the finger has clearly moved', () => {
    expect(pullIntent(0, 0)).toBe('undecided')
    expect(pullIntent(3, PULL_SLOP - 4)).toBe('undecided')
  })
  it('is a pull only when moving mostly down', () => {
    expect(pullIntent(0, 20)).toBe('pull')
    expect(pullIntent(-5, 20)).toBe('pull')
    expect(pullIntent(0, -20)).toBe('other')
    expect(pullIntent(20, 20)).toBe('other')
    expect(pullIntent(-40, 10)).toBe('other')
  })
})

describe('pullProgress', () => {
  it('runs from 0 at the slop to 1 at the arming distance, and no further', () => {
    expect(pullProgress(-50)).toBe(0)
    expect(pullProgress(PULL_SLOP)).toBe(0)
    expect(pullProgress((PULL_SLOP + PULL_ARM) / 2)).toBeCloseTo(0.5)
    expect(pullProgress(PULL_ARM - 1)).toBeLessThan(1)
    expect(pullProgress(PULL_ARM)).toBe(1)
    expect(pullProgress(PULL_ARM * 3)).toBe(1)
  })
})

describe('pullsLive', () => {
  const payload = (p: object) => ({ data: p as LivePayload })
  it('asks again during a game, just before one, and after a failed first load', () => {
    expect(pullsLive(payload({ state: 'LIVE', game: { status: 'in_progress' } }))).toBe(true)
    expect(pullsLive(payload({ state: 'NO_ACTIVE_GAME', upcoming: { game_id: '1' } }))).toBe(true)
    expect(pullsLive({ error: new Error('HTTP 500') })).toBe(true)
  })
  it('leaves the database alone otherwise', () => {
    expect(pullsLive(undefined)).toBe(false)
    expect(pullsLive({})).toBe(false)
    expect(pullsLive(payload({ state: 'NO_ACTIVE_GAME', game: null, upcoming: null }))).toBe(false)
    expect(pullsLive(payload({ state: 'LIVE', game: { status: 'final' } }))).toBe(false)
  })
})
