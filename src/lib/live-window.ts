// When a Clippers game could be live, from the prebuilt schedule
// (/data/home.json: next_game + upcoming_schedule). The TopBar chip and the
// Live page only poll /api/live inside this window: every /api/live render
// queries the database, and Neon Free bills each wake-up for at least 5
// minutes of compute, so idle polling from open tabs kept it awake all day.
// A game the client has seen end (finishedGameOf) no longer holds it open.
// Pure.

/**
 * Polling starts this long before tip. The live poller's first (pre-tip)
 * snapshot lands at tip − 10 min; before it /api/live can only answer "no
 * game", so an earlier start just kept Neon awake.
 */
export const LIVE_LEAD_MS = 20 * 60_000
/** And stops this long after tip (long overtimes and delays included). */
export const LIVE_TAIL_MS = 6 * 60 * 60_000

export interface ScheduledTip {
  game_id?: number | string
  start_time_utc: string | null
  /** US Eastern calendar date, YYYY-MM-DD. */
  game_date: string
}

/** The game an /api/live payload says is over: a final game, or NO_ACTIVE_GAME's finished_game_id. */
export function finishedGameOf(
  d: { game?: { game_id: string; status?: string } | null; finished_game_id?: string | null } | null | undefined
): string | null {
  if (!d) return null
  if (d.game?.status === 'final') return String(d.game.game_id)
  return d.finished_game_id ?? null
}

const ET_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Whether any game in `games` could be live at `now` (ms); games in `finished` are over and don't count. */
export function liveWindowOpen(
  games: ReadonlyArray<ScheduledTip | null | undefined>,
  now: number,
  finished: ReadonlySet<string> = new Set()
): boolean {
  const today = ET_DATE.format(new Date(now))
  for (const g of games) {
    if (!g) continue
    if (g.game_id !== undefined && finished.has(String(g.game_id))) continue
    const tip = g.start_time_utc ? Date.parse(g.start_time_utc) : NaN
    if (Number.isFinite(tip)) {
      if (now >= tip - LIVE_LEAD_MS && now <= tip + LIVE_TAIL_MS) return true
    } else if (g.game_date === today) {
      // No tip time yet: the whole game day counts.
      return true
    }
  }
  return false
}
