import { describe, expect, it } from 'vitest'
import { firstScore, nextScore } from './score-flash'

describe('score flash', () => {
  it('stays still on first load, including when the score arrives after the page', () => {
    expect(firstScore(88)).toMatchObject({ changes: 0, flashing: false })
    expect(nextScore(firstScore(null), 88)).toEqual({ value: 88, changes: 0, flashing: false })
  })

  it('leaves the state alone when a refresh brings the same score, so only the team that scored flashes', () => {
    const before = firstScore(88)
    expect(nextScore(before, 88)).toBe(before)
  })

  it('flashes on a change and replays when a second one lands mid-flash', () => {
    const one = nextScore(firstScore(88), 90)
    expect(one).toEqual({ value: 90, changes: 1, flashing: true })
    // A new count keys a new element, which restarts the animation.
    expect(nextScore(one, 91)).toEqual({ value: 91, changes: 2, flashing: true })
  })

  it('does not flash when the score drops out or comes back', () => {
    const gone = nextScore(firstScore(88), null)
    expect(gone.flashing).toBe(false)
    expect(nextScore(gone, 88).flashing).toBe(false)
  })
})
