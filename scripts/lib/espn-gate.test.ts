import { describe, expect, it } from 'vitest';
import { espnRulesOutGame, espnScoreboardUrl, scoreboardClear, scoreboardDays } from './espn-gate';

const ev = (abbrs: [string, string], date: string, state = 'pre') => ({
  date,
  status: { type: { state } },
  competitions: [{ competitors: abbrs.map((abbreviation) => ({ team: { abbreviation } })) }],
});

const now = Date.parse('2026-12-01T18:20:00Z'); // 1:20 pm ET
const LEAD = 300;
const from = now - 4 * 3600_000;
const to = now + LEAD * 60_000;

describe('scoreboardDays', () => {
  it('lists every US Eastern day the window touches', () => {
    expect(scoreboardDays(from, to)).toEqual(['20261201']);
    // 23:20 UTC → 18:20 ET; window runs to 04:20 UTC = 23:20 ET same day
    const late = Date.parse('2026-12-02T03:20:00Z'); // 22:20 ET Dec 1
    expect(scoreboardDays(late - 4 * 3600_000, late + LEAD * 60_000)).toEqual(['20261201', '20261202']);
  });
});

describe('scoreboardClear', () => {
  it('is clear when the Clippers have no game in the window', () => {
    expect(scoreboardClear({ events: [ev(['BOS', 'NYK'], '2026-12-02T00:30:00Z')] }, from, to)).toBe(true);
    expect(scoreboardClear({ events: [ev(['LAC', 'DEN'], '2026-12-03T03:00:00Z')] }, from, to)).toBe(true);
    expect(scoreboardClear({ events: [] }, from, to)).toBe(true);
  });

  it('is not clear for a Clippers game tipping in the window or tipped in the last 4 hours', () => {
    expect(scoreboardClear({ events: [ev(['LAC', 'DEN'], '2026-12-01T23:00:00Z')] }, from, to)).toBe(false);
    expect(scoreboardClear({ events: [ev(['PHX', 'LAC'], '2026-12-01T15:00:00Z')] }, from, to)).toBe(false);
  });

  it('is not clear for a Clippers game in progress, wherever its tip is', () => {
    expect(scoreboardClear({ events: [ev(['LAC', 'DEN'], '2026-12-01T05:00:00Z', 'in')] }, from, to)).toBe(false);
  });

  it('is not clear for a Clippers game with no usable tip, or a body that is not a scoreboard', () => {
    expect(scoreboardClear({ events: [{ ...ev(['LAC', 'DEN'], ''), date: undefined }] }, from, to)).toBe(false);
    expect(scoreboardClear({}, from, to)).toBe(false);
    expect(scoreboardClear(null, from, to)).toBe(false);
  });
});

describe('espnRulesOutGame', () => {
  it('rules out a game only when every scoreboard day is clear', async () => {
    const urls: string[] = [];
    const ok = await espnRulesOutGame(now, LEAD, async (u) => (urls.push(u), { events: [] }));
    expect(ok).toBe(true);
    expect(urls).toEqual([espnScoreboardUrl('20261201')]);
  });

  it('falls back to the database on a game, a fetch error, or a bad body', async () => {
    expect(await espnRulesOutGame(now, LEAD, async () => ({ events: [ev(['LAC', 'UTA'], '2026-12-01T22:00:00Z')] }))).toBe(false);
    expect(await espnRulesOutGame(now, LEAD, async () => { throw new Error('timeout'); })).toBe(false);
    expect(await espnRulesOutGame(now, LEAD, async () => ({ nope: true }))).toBe(false);
  });
});
