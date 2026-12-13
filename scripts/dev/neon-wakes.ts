// Read-only, no DB: estimates Neon wakes per day from GitHub Actions runs.
// Usage: tsx scripts/dev/neon-wakes.ts --days 7
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { DB_WORKFLOWS, wakesByDay, type Interval } from '../lib/neon-wakes.js';

const run = promisify(execFile);

interface GhRun {
  databaseId: number;
  workflowName: string;
  event: string;
  status: string;
  conclusion: string;
  startedAt: string;
  updatedAt: string;
}

async function gh(args: string[]): Promise<string> {
  const { stdout } = await run('gh', args, { maxBuffer: 64 * 1024 * 1024 });
  return stdout;
}

/** Scheduled runs whose only non-skipped job is a guard did no DB work. */
async function didRealWork(id: number): Promise<boolean> {
  const out = JSON.parse(await gh(['run', 'view', String(id), '--json', 'jobs'])) as {
    jobs: { name: string; conclusion: string }[];
  };
  return out.jobs.some((j) => j.conclusion !== 'skipped' && !j.name.startsWith('guard'));
}

async function main() {
  const i = process.argv.indexOf('--days');
  const days = i >= 0 ? Number(process.argv[i + 1]) : 7;
  if (!Number.isFinite(days) || days <= 0) throw new Error('usage: neon-wakes.ts --days N');
  const since = new Date(Date.now() - days * 86_400_000).toISOString();

  const runs = JSON.parse(
    await gh([
      'run', 'list', '--limit', '1000', '--created', `>=${since}`,
      '--json', 'databaseId,workflowName,event,status,conclusion,startedAt,updatedAt',
    ]),
  ) as GhRun[];

  const candidates = runs.filter(
    (r) => DB_WORKFLOWS.includes(r.workflowName) && r.status === 'completed' && r.conclusion !== 'cancelled',
  );

  const intervals: Interval[] = [];
  for (const r of candidates) {
    if (r.event === 'schedule' && !(await didRealWork(r.databaseId))) continue;
    intervals.push({ start: Date.parse(r.startedAt), end: Date.parse(r.updatedAt) });
  }

  const byDay = wakesByDay(intervals);
  const keys = Object.keys(byDay).sort();
  for (const k of keys) console.log(`${k} wakes=${byDay[k]}`);
  const total = keys.reduce((s, k) => s + byDay[k], 0);
  console.log(`average=${(total / days).toFixed(1)}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
