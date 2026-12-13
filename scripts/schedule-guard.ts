// CLI for the reusable schedule-guard workflow.
// Usage: tsx scripts/schedule-guard.ts --workflow <file.yml> --hours <n>
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_OUTPUT.
// Never imports lib/db: a skipped run must not wake Neon.
import { appendFileSync } from 'node:fs';
import { decideSkip, type GuardRun } from './lib/schedule-guard.js';

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (!v) throw new Error(`missing --${name}`);
  return v;
}

async function fetchRuns(file: string, sinceMs: number): Promise<GuardRun[] | null> {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) return null;
  const created = encodeURIComponent(`>=${new Date(sinceMs).toISOString()}`);
  const url = `https://api.github.com/repos/${repo}/actions/workflows/${file}/runs?per_page=30&created=${created}`;
  try {
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.log(`schedule-guard: workflow runs API returned HTTP ${res.status}`);
      return null;
    }
    const json = (await res.json()) as { workflow_runs?: GuardRun[] };
    return Array.isArray(json.workflow_runs) ? json.workflow_runs : null;
  } catch {
    return null;
  }
}

async function main() {
  const workflow = arg('workflow');
  const hours = Number(arg('hours'));
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('--hours must be a positive number');
  const now = Date.now();
  const selfId = Number(process.env.GITHUB_RUN_ID ?? 0);
  const runs = await fetchRuns(workflow, now - hours * 3_600_000);
  const skip = decideSkip(runs, selfId, now, hours);
  const reason =
    runs === null ? 'API unreadable, running' : skip ? `another ${workflow} run covered the last ${hours}h, skipping` : `no covering ${workflow} run in the last ${hours}h, running`;
  console.log(`schedule-guard: ${reason}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `skip=${skip}\n`);
}

main().catch((e) => {
  // Fail open: a broken guard must never suppress a sync.
  console.error(`schedule-guard: ${e instanceof Error ? e.message : e}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'skip=false\n');
});
