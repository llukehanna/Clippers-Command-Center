/** Kept beyond each screen edge: covers the transition's 6px rise and content showing under Safari's bars. */
const MARGIN = 120

/**
 * The clip-path that trims an element to the part on screen, given its top and
 * bottom relative to the viewport. Empty when nothing needs trimming.
 */
export function screenClip(top: number, bottom: number, viewportHeight: number): string {
  const above = Math.max(0, Math.floor(-top - MARGIN))
  const below = Math.max(0, Math.floor(bottom - viewportHeight - MARGIN))
  return above || below ? `inset(${above}px 0 ${below}px)` : ''
}
