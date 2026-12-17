// The address of an order's own page on the website (its receipt), as the order's page in the office shows it.
// Pure. The token is a bearer: it is read on its own for this one address (getReceiptLink) and is on no type the
// pages share; never logged, never in an error.

/** The link, or why there is none to show: the order has no token (made before every order got one), or this server does not know the website's address. */
export type ReceiptLink = { address: string } | { address: null; why: 'no_link' | 'no_site' }

/** `site` is the website's origin (storeOrigin of STORE_SITE_URL), or null. */
export function receiptLinkFrom(token: string | null | undefined, site: string | null): ReceiptLink {
  if (!token) return { address: null, why: 'no_link' }
  if (site === null) return { address: null, why: 'no_site' }
  return { address: `${site}/order/${encodeURIComponent(token)}` }
}
