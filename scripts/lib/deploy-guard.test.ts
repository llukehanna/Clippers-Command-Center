import { describe, expect, it } from 'vitest';
import { decideDeploy, type Run } from '../deploy-guard.mjs';

const SELF = 999;
let nextId = 1;
const run = (created: string, over: Partial<Run> = {}): Run => ({
  id: nextId++, status: 'completed', conclusion: 'success', event: 'workflow_dispatch',
  created_at: created, updated_at: created, run_started_at: created, ...over,
});
const at = (hhmm: string) => `2026-12-17T${hhmm}:00Z`;

describe('decideDeploy', () => {
  it('deploys when the API was unreadable, there is no deploy on record, or the last one failed', () => {
    expect(decideDeploy(SELF, null, {}).deploy).toBe(true);
    expect(decideDeploy(SELF, [], {}).deploy).toBe(true);
    expect(decideDeploy(SELF, [run(at('10:30'), { conclusion: 'failure' }), run(at('09:00'))], {}).deploy).toBe(true);
    expect(decideDeploy(SELF, [run(at('10:30'))], { 'sync-odds.yml': null }).deploy).toBe(true);
  });

  it('skips when every write since has been deployed', () => {
    // post-game 10:00–10:25 dispatched the 10:24 deploy, which succeeded.
    const deploy = run(at('10:24'), { updated_at: at('10:50') });
    const postGame = run(at('10:00'), { updated_at: at('10:25') });
    // sync-odds at 06:05 and 12:05 stored nothing (no dispatch).
    const odds = [run(at('12:05'), { updated_at: at('12:07') }), run(at('06:05'), { updated_at: at('06:07') })];
    const d = decideDeploy(SELF, [run(at('11:30'), { id: SELF, status: 'in_progress', conclusion: null }), deploy], {
      'post-game.yml': [postGame], 'sync-odds.yml': odds,
    });
    expect(d).toMatchObject({ deploy: false });
  });

  it('ignores cancelled (superseded) deploy runs when finding the last one', () => {
    const ok = run(at('09:00'), { updated_at: at('09:20') });
    const cancelled = run(at('10:00'), { conclusion: 'cancelled' });
    expect(decideDeploy(SELF, [cancelled, ok], {}).deploy).toBe(false);
  });

  it("deploys when a sync's own deploy didn't succeed", () => {
    const ok = run(at('09:00'), { updated_at: at('09:20') });
    const sync = run(at('14:05'), { updated_at: at('14:08') });
    const itsDeploy = run(at('14:08'), { conclusion: 'cancelled' }); // cancelled, never replaced
    const d = decideDeploy(SELF, [itsDeploy, ok], { 'sync-schedule.yml': [sync] });
    expect(d.deploy).toBe(true);
    expect(d.reason).toMatch(/sync-schedule\.yml/);
  });

  it('deploys after a failed or cancelled data run that ended after the last deploy started', () => {
    const ok = run(at('09:00'), { updated_at: at('09:20') });
    expect(decideDeploy(SELF, [ok], { 'post-game.yml': [run(at('10:00'), { updated_at: at('10:30'), conclusion: 'failure' })] }).deploy).toBe(true);
    expect(decideDeploy(SELF, [ok], { 'sync-odds.yml': [run(at('08:00'), { updated_at: at('08:02'), conclusion: 'failure' })] }).deploy).toBe(false);
  });

  it('deploys after a writer that never dispatches succeeded', () => {
    const ok = run(at('09:00'), { updated_at: at('09:20') });
    expect(decideDeploy(SELF, [ok], { 'game-night.yml': [run(at('09:30'), { updated_at: at('09:32') })] }).deploy).toBe(true);
    expect(decideDeploy(SELF, [ok], { 'game-night.yml': [run(at('08:30'), { updated_at: at('08:32') })] }).deploy).toBe(false);
  });

  it('ignores data runs still in progress', () => {
    const ok = run(at('09:00'), { updated_at: at('09:20') });
    expect(decideDeploy(SELF, [ok], { 'post-game.yml': [run(at('10:00'), { status: 'in_progress', conclusion: null })] }).deploy).toBe(false);
  });
});
