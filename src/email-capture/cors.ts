/**
 * The origins when ALLOWED_ORIGINS is unset: the old route's (the website's two local dev servers and its bare
 * host), and the website's canonical host, www, which the old list lacked (the popup's page is served from www, so
 * without it an unset variable refused the popup). The first one is still what a caller that is not allowed is answered with.
 */
export const DEFAULT_ALLOWED_ORIGINS: readonly string[] = ['http://localhost:3000', 'http://localhost:3001', 'https://squarage.com', 'https://www.squarage.com']

/** ALLOWED_ORIGINS split on commas (not trimmed, as before), or the defaults when it is unset. */
export function allowedOrigins(value: string | undefined): readonly string[] {
  return value === undefined ? DEFAULT_ALLOWED_ORIGINS : value.split(',')
}

/** An origin's scheme and host, or null if it does not parse. */
function partsOf(origin: string): { scheme: string; host: string } | null {
  try {
    const url = new URL(origin)
    return { scheme: url.protocol.slice(0, -1), host: url.host }
  } catch {
    return null
  }
}

/**
 * An entry matches its own origin exactly; `*` matches any; `*.domain` (or `scheme://*.domain`) matches the
 * domain and its subdomains, by whole labels: `evilsquarage.com` is not under `squarage.com`.
 */
function matches(origin: string, entry: string): boolean {
  if (entry === '*' || entry === origin) return true
  if (!entry.includes('*.')) return false
  const parts = partsOf(origin)
  if (!parts) return false
  const rest = entry.replace('*.', '')
  const [scheme, domain] = rest.includes('://') ? rest.split('://', 2) : [null, rest]
  // An entry without a scheme allows web origins only: never javascript:, file: or the like
  if (scheme === null ? parts.scheme !== 'http' && parts.scheme !== 'https' : scheme !== parts.scheme) return false
  return parts.host === domain || parts.host.endsWith(`.${domain}`)
}

/**
 * The old route's CORS headers: the caller's origin when it is allowed, else the first allowed origin.
 * The preflight (OPTIONS) answer carries no Content-Type. Every answer says `Vary: Origin` (added here; the
 * old route had none): the allowed origin depends on the caller's, so no cache may hand one answer to another.
 */
export function corsHeaders(origin: string | null, allowed: readonly string[], { preflight = false } = {}): Record<string, string> {
  const echoed = origin && allowed.some((entry) => matches(origin, entry)) ? origin : null
  return {
    ...(preflight ? {} : { 'Content-Type': 'application/json' }),
    'Access-Control-Allow-Origin': echoed ?? allowed[0],
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
    'Access-Control-Max-Age': '86400',
  }
}
