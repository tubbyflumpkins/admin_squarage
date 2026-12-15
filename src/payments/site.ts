import 'server-only'

/**
 * This site's own address (NEXTAUTH_URL, e.g. https://admin.squarage.com): the one base a payment link is shown
 * on (the order page and the link actions) and Stripe's return addresses are built on (the checkout). Never
 * the address a page happens to be opened through, so an alias can never reach a customer. Undefined when unset.
 */
export function siteBaseUrl(env: { NEXTAUTH_URL?: string } = process.env): string | undefined {
  const url = env.NEXTAUTH_URL?.trim()
  return url ? url : undefined
}

/** siteBaseUrl, or a throw: there is no address to give a customer without it. */
export function requireSiteBaseUrl(): string {
  const url = siteBaseUrl()
  if (!url) throw new Error('No NEXTAUTH_URL: there is no address for a payment link.')
  return url
}
