// Secrets aren't in wrangler.jsonc, so `wrangler types` doesn't emit them.
// worker-configuration.d.ts declares the global `Env` and `Cloudflare.Env`
// (what `cloudflare:workers` exports as `env`) separately, so augment both.
interface LiveHubSecrets {
  /** The runner's and the app's publish credential. */
  LIVE_HUB_SECRET: string;
  /** cron-hub's credential for POST /arm (and the /poller admin routes). */
  LIVE_ARM_SECRET?: string;
  /** Fine-grained token, Actions write on GH_REPO: post-game and pregame dispatches. */
  GH_DISPATCH_TOKEN?: string;
  /** "nba" tries cdn.nba.com before ESPN (refused since Oct 2026); anything else starts on ESPN. */
  LIVE_SOURCE?: string;
}

declare namespace Cloudflare {
  interface Env extends LiveHubSecrets {}
}

interface Env extends LiveHubSecrets {}
