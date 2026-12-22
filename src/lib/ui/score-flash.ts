/** How long a changed score stays highlighted; matches .flash in globals.css. */
export const FLASH_MS = 1200

export interface ScoreFlash {
  value: number | null
  /** Changes seen so far. Keys the number's element, so each change restarts the highlight. */
  changes: number
  flashing: boolean
}

export function firstScore(value: number | null): ScoreFlash {
  return { value, changes: 0, flashing: false }
}

/** The state after an incoming score: the same object when nothing changed, and no flash for the first known score. */
export function nextScore(prev: ScoreFlash, value: number | null): ScoreFlash {
  if (value === prev.value) return prev
  if (prev.value === null || value === null) return { ...prev, value, flashing: false }
  return { value, changes: prev.changes + 1, flashing: true }
}
