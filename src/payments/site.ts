import 'server-only'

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
 * as linkOrigin takes it (server only: the studio's public site, which forwards /pay/* to admin), else
 * siteBaseUrl. A value set but not such an origin is treated as unset (never a throw on a page); Settings says so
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
