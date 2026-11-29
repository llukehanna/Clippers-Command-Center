// When a Clippers game could be live, from the prebuilt schedule
// (/data/home.json: next_game + upcoming_schedule). The TopBar chip and the
// Live page only poll /api/live inside this window: every /api/live render
// queries the database, and Neon Free bills each wake-up for at least 5
// minutes of compute, so idle polling from open tabs kept it awake all day.
// Pure.

/** Polling starts this long before tip (the runner's pre-tip snapshot lands ~10 min before). */
export const LIVE_LEAD_MS = 90 * 60_000
/** And stops this long after tip (long overtimes and delays included). */
export const LIVE_TAIL_MS = 6 * 60 * 60_000

export interface ScheduledTip {
  start_time_utc: string | null
  /** US Eastern calendar date, YYYY-MM-DD. */
  game_date: string
}

const ET_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** Whether any game in `games` could be live at `now` (ms). */
export function liveWindowOpen(games: ReadonlyArray<ScheduledTip | null | undefined>, now: number): boolean {
  const today = ET_DATE.format(new Date(now))
  for (const g of games) {
    if (!g) continue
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
