import { describe, expect, it } from 'vitest';
import { GAME_BUDGET_MS, HANDOFF_BEFORE_TIP_MS, IDLE_CHECK_MS, MIN_LIFETIME_MS, PRE_TIP_MS, idleSleepMs, preTipHandoffAt } from './runner-chain';

const MIN = 60_000;
const MAX = 330 * MIN; // the workflow's run budget

describe('preTipHandoffAt', () => {
  it('keeps the game when the run has a full game budget left at tip', () => {
    const started = 0;
    const tip = MAX - GAME_BUDGET_MS + PRE_TIP_MS; // exactly enough
    expect(preTipHandoffAt(started, MAX, tip)).toBeNull();
    expect(preTipHandoffAt(started, MAX, 60 * MIN)).toBeNull(); // started an hour before tip: 4h20 left at tip − 10
    // started 1h50 before tip (Dec 2): 3h40 left — short of the 4 h budget, so it hands off pre-tip
    expect(preTipHandoffAt(started, MAX, 110 * MIN)).toBe(110 * MIN - HANDOFF_BEFORE_TIP_MS);
  });

  it('hands off 40 minutes before tip when the run would run out during the game', () => {
    const tip = 4 * 60 * MIN; // started 4 h before tip: ~1h40 of budget left at tip
    expect(preTipHandoffAt(0, MAX, tip)).toBe(tip - HANDOFF_BEFORE_TIP_MS);
  });

  it('never hands off sooner than its minimum lifetime', () => {
    const started = 1_000_000;
    const tip = started + 5 * MIN; // tip almost upon us, budget huge → keeps it
    expect(preTipHandoffAt(started, MAX, tip)).toBeNull();
    // a run with a tiny budget and an imminent tip still lives MIN_LIFETIME_MS
    expect(preTipHandoffAt(started, 30 * MIN, started + 30 * MIN)).toBe(started + MIN_LIFETIME_MS);
  });
});

describe('idleSleepMs', () => {
  it('re-checks hourly while there is time', () => {
    expect(idleSleepMs(0, MAX, 0)).toBe(IDLE_CHECK_MS);
  });

  it('shortens the last sleep to land just before the time limit, then hands off', () => {
    const handOffAt = MAX - 10 * MIN;
    expect(idleSleepMs(0, MAX, handOffAt - 15 * MIN)).toBe(15 * MIN);
    expect(idleSleepMs(0, MAX, handOffAt)).toBeNull();
    expect(idleSleepMs(0, MAX, MAX)).toBeNull();
  });

  it('never hands off before its minimum lifetime, even with a tiny budget', () => {
    expect(idleSleepMs(0, 5 * MIN, 0)).toBe(MIN_LIFETIME_MS);
    expect(idleSleepMs(0, 5 * MIN, MIN_LIFETIME_MS)).toBeNull();
  });
});
