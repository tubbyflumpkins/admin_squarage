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

/**
 * The base every payment link is built on: the address an admin copies (the order page and the link actions) and
 * the address Stripe sends the customer back to (the session's return_url). PAY_LINK_BASE when set (server only:
 * the studio's public site, which forwards /pay/* to admin; an origin as linkOrigin takes it), else
 * siteBaseUrl. Never a value from a request. Undefined when neither is set, and when PAY_LINK_BASE is set but not
 * such an origin: a mistyped base gives no link rather than one on the wrong site.
 */
export function payBaseUrl(env: { NEXTAUTH_URL?: string; PAY_LINK_BASE?: string } = process.env): string | undefined {
  const set = env.PAY_LINK_BASE?.trim()
  if (!set) return siteBaseUrl(env)
  return linkOrigin(set) ?? undefined
}

/** payBaseUrl, or a throw: there is no address to give a customer without it. */
export function requirePayBaseUrl(): string {
  const url = payBaseUrl()
  if (!url) throw new Error('No base for a payment link: NEXTAUTH_URL is unset, or PAY_LINK_BASE is not an https origin.')
  return url
}
