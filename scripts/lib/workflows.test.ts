import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
const dir = '.github/workflows';
const wf = (f: string) => readFileSync(`${dir}/${f}`, 'utf8');
const GUARDED: Array<[string, string, number]> = [
  ['sync-odds.yml', '17 */6 * * *', 5], ['sync-schedule.yml', '17 14 * * *', 20], ['sync-franchise-moves.yml', '12 14 * * *', 20],
  ['sync-franchise-contracts.yml', '17 15 * * 1', 144], ['post-game.yml', '12 10 * * *', 12], ['deploy-app.yml', '42 11 * * *', 6],
];
describe('workflow invariants', () => {
  it('sync-media syncs once per dispatch: no schedule, no loop, short timeout', () => {
    const t = wf('sync-media.yml');
    expect(t).not.toMatch(/^\s*schedule:/m);
    expect(t).not.toMatch(/sleep 3600|while \[/);
    expect(t).toMatch(/timeout-minutes: 15/);
    expect(t).toMatch(/workflow_dispatch:/);
  });
  it.each(GUARDED)('%s keeps its fallback cron behind the schedule guard', (f, cron, hours) => {
    const t = wf(f);
    expect(t).toContain(`- cron: '${cron}'`);
    expect(t).toContain('uses: ./.github/workflows/schedule-guard.yml');
    expect(t).toMatch(new RegExp(`workflow: ${f.replace('.', '\\.')}, hours: ${hours} }`));
    expect(t).toContain("needs.guard.outputs.skip != 'true'");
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
    for (const f of [
      'sync-media.yml', 'sync-odds.yml', 'sync-schedule.yml', 'sync-franchise-moves.yml',
      'sync-franchise-contracts.yml', 'post-game.yml', 'deploy-app.yml', 'game-night.yml',
    ]) expect(list).toContain(f);
  });
});
