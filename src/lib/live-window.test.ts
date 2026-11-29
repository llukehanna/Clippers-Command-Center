import { describe, expect, it } from 'vitest'
import { LIVE_LEAD_MS, LIVE_TAIL_MS, liveWindowOpen } from './live-window'

const tip = Date.parse('2026-12-02T03:30:00Z') // 7:30 pm PT Dec 1 = Dec 1 ET... game_date below
const game = { start_time_utc: '2026-12-02T03:30:00Z', game_date: '2026-12-01' }

describe('liveWindowOpen', () => {
  it('opens 90 minutes before tip and closes 6 hours after', () => {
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
})
