import 'server-only'
import { PAY_TOKEN, payAddress } from './payment'

/**
 * This site's own address (NEXTAUTH_URL, e.g. https://admin.squarage.com). Never the address a page happens to be
 * opened through, so an alias can never reach a customer. Undefined when unset.
 */
export function siteBaseUrl(env: { NEXTAUTH_URL?: string } = process.env): string | undefined {
  const url = env.NEXTAUTH_URL?.trim()
  return url ? url : undefined
}

/**
 * An origin a payment link may be built on: https, or http only for 127.0.0.1 (this machine), with no user,
 * password, path, query or fragment. The origin, or null.
 */
export function linkOrigin(value: string): string | null {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return null
  }
  const allowed = url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1')
  if (!allowed || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') return null
  return url.origin
}

type BaseEnv = { NEXTAUTH_URL?: string; PAY_LINK_BASE?: string }

/**
 * The base every payment link is built on: the address an admin copies (the order page and the link actions) and
 * the address Stripe sends the customer back to (the session's return_url). PAY_LINK_BASE when set and an origin
 * as linkOrigin takes it (server only: the studio's public site, which has its own /pay/<token> page and pays the
 * order there, src/store/payOrder.ts), else siteBaseUrl. A value set but not such an origin is treated as unset (never a throw on a page); Settings says so
 * (payLinkBaseInvalid). Never a value from a request. Undefined only when the site's own base is unset too.
 */
export function payBaseUrl(env: BaseEnv = process.env): string | undefined {
  const set = env.PAY_LINK_BASE?.trim()
  return (set ? linkOrigin(set) : null) ?? siteBaseUrl(env)
}

/** PAY_LINK_BASE is set but not an origin linkOrigin takes: links use the site's own base, and Settings says so. */
export function payLinkBaseInvalid(env: BaseEnv = process.env): boolean {
  const set = env.PAY_LINK_BASE?.trim()
  return Boolean(set) && linkOrigin(set!) === null
}

/** payBaseUrl, or a throw: there is no address to give a customer without it. */
export function requirePayBaseUrl(): string {
  const url = payBaseUrl()
  if (!url) throw new Error('No base for a payment link: NEXTAUTH_URL is unset.')
  return url
}

/** The hosts a header names: one, or a proxy's list of them. Lower case; none for a header that is absent. */
const hostsIn = (header: string | null): string[] => (header ?? '').split(',').map((one) => one.trim().toLowerCase()).filter((one) => one !== '')

/**
 * Where this server's own /pay/<token> sends a customer, or null to serve the page here.
 *
 * Ruled 2026-12-21: a customer pays on the studio's website and never sees this server's address. So once the pay
 * link base is set to an origin (PAY_LINK_BASE: the website), a link opened on this server is answered with a
 * redirect to the same token on the base, where the website's own page pays the order. Null, and the page served
 * here exactly as before, when:
 * - the base is unset, or set but not an origin (payBaseUrl then uses this site's own address too);
 * - the token is not a pay token: it is never put into an address, and the page answers its own 404;
 * - the request arrived through the base's own host (`arrived`: the request's forwarded host and its host, as
 *   headers give them). That is a website that forwards /pay/* to this server, the way the base was first used: a
 *   redirect would send it round for ever, and the customer is on the website's address already.
 * The address is the base's and the token's alone: no note, no query, nothing of this server's.
 */
export function payRedirect(token: string, arrived: readonly (string | null)[], env: BaseEnv = process.env): string | null {
  const set = env.PAY_LINK_BASE?.trim()
  const base = set ? linkOrigin(set) : null
  if (base === null || !PAY_TOKEN.test(token)) return null
  const host = new URL(base).host.toLowerCase()
  if (arrived.some((header) => hostsIn(header).includes(host))) return null
  return payAddress(base, token)
}

/** The hosts a request arrived through, for payRedirect: its forwarded host (a proxy's), then its own. */
export function arrivedThrough(headers: { get(name: string): string | null }): (string | null)[] {
  return [headers.get('x-forwarded-host'), headers.get('host')]
}
