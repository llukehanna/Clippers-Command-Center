// src/lib/canonical-host.ts
// Which host-level redirect worker.ts does before anything else. Pure URL in,
// URL out, so it is unit tested in Node.
//
// The site moved from clippers.lukeghanna.com to clippers.lukehanna.com
// (2026-12). Cloudflare zone rules on lukeghanna.com 308 every old-host
// request to the new host except /__move/* and /sw.js, which reach this
// Worker on the old host. So:
//
// - The canonical host is never redirected (a Worker redirect from the new
//   host back to an old one would loop against the zone rule).
// - clippers.lukeghanna.com is served as-is: the zone rule owns that redirect,
//   so it can be switched on only after the new host is verified, and a deploy
//   that fails to attach the new custom domain can't strand visitors.
// - ccc.lukeghanna.com, the older alias, 308s to the canonical host here as it
//   always has, now pointing at the new one.
// - /__move/* and /sw.js are never redirected on any host: a service worker
//   script fetch can't follow a redirect, and the zone rule exempts them too.

export const CANONICAL_ORIGIN = 'https://clippers.lukehanna.com'

/** Old alias the Worker itself sends to the canonical host. */
const ALIAS_HOSTS = new Set(['ccc.lukeghanna.com'])

/** Paths the zone rules leave on the old hosts; never redirected here. */
export function isExemptPath(pathname: string): boolean {
  return pathname === '/sw.js' || pathname === '/__move' || pathname.startsWith('/__move/')
}

/** The canonical URL for a request on an alias host, or null to serve it. */
export function hostRedirect(url: URL): string | null {
  if (!ALIAS_HOSTS.has(url.hostname)) return null
  if (isExemptPath(url.pathname)) return null
  return `${CANONICAL_ORIGIN}${url.pathname}${url.search}`
}
