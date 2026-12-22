import { storeOrigin } from '@/store/origin'

// Whether the website's order page (`/order/<token>`) is switched on, as mail reads it. Every customer email of an
// order is built around that page, so the two things that depend on it ask HERE, never the variable themselves:
// - buildOrderEmail (orderMail.ts) refuses an email while it is off ("Not sent: the website's order page is not
//   switched on yet."), and
// - the webhook (paidSessionBatch) queues no confirmation for a paid office order while it is off, so such an
//   order is as it always was: no email row, and nothing about a confirmation on its page.
// No Node module here: the webhook's route and the mail sender both import it.

/** The website's origin (STORE_SITE_URL), or null when it is unset or not an address. The one read of it for mail. */
export const orderSiteUrl = (env: { [name: string]: string | undefined } = process.env): string | null => storeOrigin(env.STORE_SITE_URL)

/** The one test of "the website's order page is switched on": the site's origin is known. */
export const orderPageOn = (siteUrl: string | null): siteUrl is string => siteUrl !== null
