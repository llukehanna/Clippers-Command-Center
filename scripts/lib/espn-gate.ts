// Can the hourly game-night launch skip the database? It asks ESPN's public
// scoreboard (no auth, no DB) whether a Clippers game tips inside the
// runner's window. Neon Free bills every wake-up for at least 5 minutes of
// compute, and the launcher fires ~15 times a day, almost always for nothing.
// Only a clean "no Clippers game anywhere near" from every scoreboard day
// skips the DB; any error, odd shape or game in the window falls back to the
// usual DB check (findLiveCandidates), so a flaky ESPN can never cost a game.

export const espnScoreboardUrl = (yyyymmdd: string) =>
  `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${yyyymmdd}`;

/** Same window as findLiveCandidates: tipped within the last 4 hours, or tips within `leadMinutes`. */
export const PAST_WINDOW_MS = 4 * 60 * 60_000;

const ET_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });

/** The ESPN scoreboard days (US Eastern, YYYYMMDD) that cover [from, to]. */
export function scoreboardDays(from: number, to: number): string[] {
  const days = new Set<string>();
  for (let t = from; t < to; t += 60 * 60_000) days.add(ET_DAY.format(new Date(t)).replaceAll('-', ''));
  days.add(ET_DAY.format(new Date(to)).replaceAll('-', ''));
  return [...days];
}

interface RawEvent {
  date?: string;
  status?: { type?: { state?: string } };
  competitions?: Array<{ competitors?: Array<{ team?: { abbreviation?: string } }> }>;
}

/**
 * Whether one scoreboard body proves no Clippers game is in [from, to]:
 * false for a Clippers game in the window, one in progress, one with no
 * usable tip time, or a body that isn't a scoreboard.
 */
export function scoreboardClear(body: unknown, from: number, to: number): boolean {
  const events = (body as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return false;
  for (const e of events as RawEvent[]) {
    const teams = e.competitions?.[0]?.competitors?.map((c) => c.team?.abbreviation) ?? [];
    if (!teams.includes('LAC')) continue;
    if (e.status?.type?.state === 'in') return false;
    const tip = e.date ? Date.parse(e.date) : NaN;
    if (!Number.isFinite(tip)) return false;
    if (tip >= from && tip <= to) return false;
  }
  return true;
}

export type FetchJson = (url: string) => Promise<unknown>;

/** True only when ESPN shows no Clippers game in the runner's window. Never throws. */
export async function espnRulesOutGame(now: number, leadMinutes: number, fetchJson: FetchJson): Promise<boolean> {
  const from = now - PAST_WINDOW_MS;
  const to = now + leadMinutes * 60_000;
  try {
    const bodies = await Promise.all(scoreboardDays(from, to).map((d) => fetchJson(espnScoreboardUrl(d))));
    return bodies.every((b) => scoreboardClear(b, from, to));
  } catch {
    return false;
  }
}

/** fetch → JSON with a timeout; throws on any failure (espnRulesOutGame treats that as "check the DB"). */
export async function fetchJsonStrict(url: string, timeoutMs = 10_000): Promise<unknown> {
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
