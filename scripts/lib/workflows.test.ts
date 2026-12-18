import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
const dir = '.github/workflows';
const wf = (f: string) => readFileSync(`${dir}/${f}`, 'utf8');
// cron-hub dispatches these; it is their only scheduler (no GitHub cron
// fallback, so no guard job and no npm ci for a skipped slot).
const DISPATCHED = [
  'sync-media.yml', 'sync-odds.yml', 'sync-schedule.yml', 'sync-franchise-moves.yml',
  'sync-franchise-contracts.yml', 'post-game.yml', 'deploy-app.yml', 'game-night.yml',
];
describe('workflow invariants', () => {
  it('sync-media syncs once per dispatch: no schedule, no loop, short timeout', () => {
    const t = wf('sync-media.yml');
    expect(t).not.toMatch(/^\s*schedule:/m);
    expect(t).not.toMatch(/sleep 3600|while \[/);
    expect(t).toMatch(/timeout-minutes: 15/);
    expect(t).toMatch(/workflow_dispatch:/);
  });
  it.each(DISPATCHED)('%s runs on dispatch only, with no schedule guard', (f) => {
    const t = wf(f);
    expect(t).not.toMatch(/^\s*schedule:/m);
    expect(t).toMatch(/workflow_dispatch:/);
    expect(t).not.toContain('schedule-guard');
  });
  it('deploy-app coalesces data-job dispatches without ever cancelling a build', () => {
    const t = wf('deploy-app.yml');
    expect(t).toMatch(/concurrency:\n\s+group: app-deploy-wait\n\s+cancel-in-progress: true/);
    expect(t).toMatch(/concurrency:\n\s+group: app-deploy\n\s+cancel-in-progress: false/);
    expect(t).toContain('run: node scripts/deploy-guard.mts');
    expect(t).toContain("needs.guard.outputs.deploy != 'false'");
  });
  it('data jobs dispatch deploy-app only after a real change', () => {
    expect(wf('sync-odds.yml')).toContain("steps.sync.outputs.inserted != '0'");
    for (const f of ['sync-schedule.yml', 'sync-franchise-moves.yml']) {
      expect(wf(f)).toContain('steps.before.outputs.hash != steps.after.outputs.hash');
      expect(wf(f)).toContain('-f coalesce_minutes=60');
    }
  });
  it('game-night: dispatch only (live polling is on Cloudflare), one runner per mode', () => {
    const t = wf('game-night.yml');
    expect(t).not.toMatch(/^\s*schedule:/m);
    expect(t).toMatch(/concurrency:\n\s+group: game-night-\$\{\{ inputs\.mode \|\| 'live' \}\}\n\s+cancel-in-progress: false/);
    expect(t).toMatch(/options: \[live, pregame\]/);
    expect(t).toContain("GAME_NIGHT_MODE: ${{ inputs.mode || 'live' }}");
  });
  it('post-game, sync-odds and sync-schedule never run two at once', () => {
    for (const [f, g] of [['post-game.yml', 'post-game'], ['sync-odds.yml', 'sync-odds'], ['sync-schedule.yml', 'sync-schedule']])
      expect(wf(f)).toMatch(new RegExp(`group: ${g}\\n\\s+cancel-in-progress: false`));
  });
  it('keepalive re-enables every workflow that has a schedule', () => {
    const keep = wf('keepalive.yml');
    for (const f of readdirSync(dir).filter((f) => /^\s*schedule:/m.test(wf(f)))) expect(keep).toContain(f);
  });
  it('keepalive re-enables every workflow cron-hub dispatches (a disabled workflow rejects dispatches)', () => {
    const list = wf('keepalive.yml').match(/for wf in ([^;]+); do/)?.[1].split(/\s+/) ?? [];
    for (const f of DISPATCHED) expect(list).toContain(f);
  });
});
