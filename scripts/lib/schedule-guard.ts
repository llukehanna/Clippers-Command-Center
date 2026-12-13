// Decides whether a fallback `schedule` run can be skipped because the same
// workflow already succeeded (or is still running) inside the window, e.g.
// when cron-hub dispatched it. Reads the GitHub API only, never the DB, so a
// skipped run costs no Neon wake. Any doubt means "run".

export interface GuardRun {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  event: string;
}

/**
 * `runs === null` means the API could not be read: fail open and run.
 *
 * GitHub keeps one pending run per concurrency group, so a queued fallback can
 * replace (cancel) a pending push or dispatch run. When a non-schedule run
 * created after the newest covering run was cancelled, its changes are not
 * covered yet: run.
 */
export function decideSkip(runs: GuardRun[] | null, selfId: number, nowMs: number, hours: number): boolean {
  if (runs === null) return false;
  const cutoff = nowMs - hours * 3_600_000;
  // Guard-skipped schedule runs conclude success; only real work counts.
  const others = runs.filter((r) => r.id !== selfId && r.event !== 'schedule');
  const covering = others.filter(
    (r) => Date.parse(r.created_at) >= cutoff && (r.conclusion === 'success' || r.status !== 'completed'),
  );
  if (covering.length === 0) return false;
  const newestCovering = Math.max(...covering.map((r) => Date.parse(r.created_at)));
  return !others.some((r) => r.conclusion === 'cancelled' && Date.parse(r.created_at) > newestCovering);
}
