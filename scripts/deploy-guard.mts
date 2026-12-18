// Deploy guard for deploy-app.yml's daily safety-net run (cron-hub's 11:30
// UTC dispatch, or any dispatch without inputs): deploy only when data may
// have changed since the last deploy. Reads the Actions API, never the
// database, so a skipped run costs no Neon wake, no npm ci and no build.
//
// Data reaches Neon through workflows, so the run history says whether a
// deploy is owed:
// - the last finished deploy failed → deploy (retry);
// - a workflow that dispatches deploy-app after it writes (DISPATCHERS) did
//   so, and that deploy is newer than the last successful one → deploy;
// - a workflow that writes without dispatching (WRITERS: manual backfills,
//   migrations, the pregame insights refresh) succeeded after the last
//   successful deploy started → deploy;
// - any of them failed, timed out or was cancelled after the last successful
//   deploy started (it may have written part of its data) → deploy.
// Writes made outside GitHub Actions (a local script) need a manual run.
// Any API trouble means "deploy".
//
// Run directly by Node (type stripping, no dependencies, no npm ci):
//   node scripts/deploy-guard.mts
// Env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_OUTPUT.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const DISPATCHERS = [
  'post-game.yml',
  'sync-schedule.yml',
  'sync-franchise-moves.yml',
  'sync-franchise-contracts.yml',
  'sync-odds.yml',
] as const;
export const WRITERS = ['game-night.yml', 'backfill-box-scores.yml', 'backfill-league-season.yml', 'db-migrate.yml'] as const;

export interface Run {
  id: number;
  status: string;
  conclusion: string | null;
  event: string;
  created_at: string;
  updated_at: string;
  run_started_at?: string | null;
}

export interface Decision {
  deploy: boolean;
  reason: string;
}

const t = (iso: string | null | undefined) => (iso ? Date.parse(iso) : NaN);
const startOf = (r: Run) => (Number.isFinite(t(r.run_started_at)) ? t(r.run_started_at) : t(r.created_at));
const UNFINISHED = new Set(['failure', 'timed_out', 'cancelled']);
/** A dispatch made in a data run's last step can land a little after GitHub marks the run updated. */
const DISPATCH_SLACK_MS = 2 * 60_000;

/**
 * `deployRuns`: deploy-app.yml runs, newest first (this run included or not);
 * `dataRuns`: runs per data workflow file. Null anywhere means the API could
 * not be read: deploy.
 */
export function decideDeploy(
  selfId: number,
  deployRuns: Run[] | null,
  dataRuns: Record<string, Run[] | null>,
): Decision {
  if (deployRuns === null) return { deploy: true, reason: 'deploy-app runs unreadable' };
  // A cancelled deploy run was superseded (coalescing or concurrency); the run that replaced it counts.
  const others = deployRuns.filter((r) => r.id !== selfId && r.conclusion !== 'cancelled');
  const finished = others.filter((r) => r.status === 'completed').sort((a, b) => t(b.created_at) - t(a.created_at));
  if (finished.length === 0) return { deploy: true, reason: 'no finished deploy run on record' };
  if (finished[0].conclusion !== 'success') return { deploy: true, reason: `the last deploy run (${finished[0].id}) ended ${finished[0].conclusion}` };
  const lastOk = finished[0];
  const lastOkStart = startOf(lastOk);
  const dispatched = deployRuns.filter((r) => r.id !== selfId && r.event === 'workflow_dispatch');

  for (const [file, runs] of Object.entries(dataRuns)) {
    if (runs === null) return { deploy: true, reason: `${file} runs unreadable` };
    for (const w of runs) {
      if (w.status !== 'completed' || !(t(w.updated_at) > lastOkStart)) continue;
      if (w.conclusion && UNFINISHED.has(w.conclusion)) {
        return { deploy: true, reason: `${file} run ${w.id} ended ${w.conclusion} after the last deploy started` };
      }
      if (w.conclusion !== 'success') continue;
      if ((WRITERS as readonly string[]).includes(file)) {
        return { deploy: true, reason: `${file} run ${w.id} wrote after the last deploy started` };
      }
      // A dispatcher wrote only if it dispatched a deploy during its run.
      const own = dispatched.find((d) => t(d.created_at) >= startOf(w) && t(d.created_at) <= t(w.updated_at) + DISPATCH_SLACK_MS);
      if (own && t(own.created_at) > t(lastOk.created_at)) {
        return { deploy: true, reason: `${file} run ${w.id} wrote; its deploy run ${own.id} did not succeed` };
      }
    }
  }
  return { deploy: false, reason: `nothing written since deploy run ${lastOk.id} (${lastOk.created_at})` };
}

async function fetchRuns(file: string): Promise<Run[] | null> {
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token) return null;
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/${file}/runs?per_page=50`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 404) return []; // a workflow file that doesn't exist (yet) has no runs
    if (!res.ok) return null;
    const json = (await res.json()) as { workflow_runs?: Run[] };
    return Array.isArray(json.workflow_runs) ? json.workflow_runs : null;
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const selfId = Number(process.env.GITHUB_RUN_ID ?? 0);
  const files = [...DISPATCHERS, ...WRITERS];
  const [deployRuns, ...data] = await Promise.all([fetchRuns('deploy-app.yml'), ...files.map(fetchRuns)]);
  const decision = decideDeploy(selfId, deployRuns, Object.fromEntries(files.map((f, i) => [f, data[i]])));
  console.log(`deploy-guard: ${decision.deploy ? 'deploy' : 'skip'}: ${decision.reason}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${decision.deploy}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    // Fail open: a broken guard must never suppress a deploy.
    console.error(`deploy-guard: ${e instanceof Error ? e.message : e}`);
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'deploy=true\n');
  });
}
