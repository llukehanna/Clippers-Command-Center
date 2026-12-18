import { describe, expect, it } from 'vitest'
import { finishedGameOf, LIVE_LEAD_MS, LIVE_TAIL_MS, liveWindowOpen } from './live-window'

const tip = Date.parse('2026-12-02T03:30:00Z') // 7:30 pm PT Dec 1 = Dec 1 ET... game_date below
const game = { start_time_utc: '2026-12-02T03:30:00Z', game_date: '2026-12-01' }

describe('liveWindowOpen', () => {
  it('opens 20 minutes before tip (the poller starts at tip − 10) and closes 6 hours after', () => {
    expect(LIVE_LEAD_MS).toBe(20 * 60_000)
    expect(liveWindowOpen([game], tip - LIVE_LEAD_MS - 1)).toBe(false)
    expect(liveWindowOpen([game], tip - LIVE_LEAD_MS)).toBe(true)
    expect(liveWindowOpen([game], tip)).toBe(true)
    expect(liveWindowOpen([game], tip + LIVE_TAIL_MS)).toBe(true)
    expect(liveWindowOpen([game], tip + LIVE_TAIL_MS + 1)).toBe(false)
  })

  it('is closed with no games, and ignores null entries', () => {
    expect(liveWindowOpen([], tip)).toBe(false)
    expect(liveWindowOpen([null, undefined], tip)).toBe(false)
  })

  it('opens when any of several games is near', () => {
    const later = { start_time_utc: '2026-12-05T03:00:00Z', game_date: '2026-12-04' }
    expect(liveWindowOpen([later, game], tip)).toBe(true)
    expect(liveWindowOpen([later], tip)).toBe(false)
  })

  it('treats a game with no tip time as live all of its US Eastern game day', () => {
    const tbd = { start_time_utc: null, game_date: '2026-12-01' }
    expect(liveWindowOpen([tbd], Date.parse('2026-12-01T16:00:00Z'))).toBe(true) // 11 am ET Dec 1
    expect(liveWindowOpen([tbd], Date.parse('2026-12-02T06:00:00Z'))).toBe(false) // 1 am ET Dec 2
  })

  it('treats an unparseable tip like a missing one', () => {
    expect(liveWindowOpen([{ start_time_utc: 'soon', game_date: '2026-12-01' }], Date.parse('2026-12-01T18:00:00Z'))).toBe(true)
  })

  it('ignores a game the client has seen end', () => {
    const withId = { ...game, game_id: 42 }
    expect(liveWindowOpen([withId], tip, new Set(['42']))).toBe(false)
    expect(liveWindowOpen([withId], tip, new Set(['7']))).toBe(true)
    expect(liveWindowOpen([game], tip, new Set(['42']))).toBe(true) // no id: can't be matched
  })
})

describe('finishedGameOf', () => {
  it('reads a final game or NO_ACTIVE_GAME\'s finished_game_id', () => {
    expect(finishedGameOf({ game: { game_id: '42', status: 'final' } })).toBe('42')
    expect(finishedGameOf({ game: { game_id: '42', status: 'in_progress' } })).toBeNull()
    expect(finishedGameOf({ game: null, finished_game_id: '41' })).toBe('41')
    expect(finishedGameOf({ game: null })).toBeNull()
    expect(finishedGameOf(undefined)).toBeNull()
  })
})
