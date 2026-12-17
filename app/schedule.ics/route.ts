import { icsResponse, loadIcsGames } from '@/src/lib/data/schedule-ics';

// Prerendered at build (rebuilt whenever the schedule syncs).
export const dynamic = 'force-static';

// Subscribable feed: webcal://clippers.lukehanna.com/schedule.ics
// (old subscriptions to clippers.lukeghanna.com reach it through the zone redirect)
export async function GET() {
  return icsResponse(await loadIcsGames({}), { calName: 'Clippers' });
}
