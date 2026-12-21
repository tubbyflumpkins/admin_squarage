import 'server-only'
import { makeSendMail, type SendMailOptions } from '@/mail/send'
import { AFTER_LINK, BEFORE_CODE, BETWEEN } from './welcomeEmail.email'

/** The subject the old admin sends the welcome email with. */
export const WELCOME_SUBJECT = 'Welcome to Squarage! Your 10% discount is inside'

/** Text made safe inside HTML, attributes included. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
}

/**
 * How the Shop Now link carries the code. `query`: `https://squarage.com/collections?discount=<code>`, as the old
 * admin's email has it, for a code made in Shopify. `fragment`: `https://www.squarage.com/collections#discount=<code>`,
 * for a code made at Stripe (DISCOUNT_CODES=stripe): a fragment never reaches a server, a Referer or the page's
 * data, the website reads either form, and the host is the site's canonical one (every absolute address uses www;
 * the bare host only redirects to it). The footer's Website link takes www with it.
 */
export type WelcomeLink = 'query' | 'fragment'

// The two places of the generated template (welcomeEmail.email.ts) a Stripe code's email differs: the end of the
// part before the link's code, and the footer's link to the site
const QUERY_LINK = 'href="https://squarage.com/collections?discount='
const FRAGMENT_LINK = 'href="https://www.squarage.com/collections#discount='
const BARE_SITE = 'href="https://squarage.com"'
const CANONICAL_SITE = 'href="https://www.squarage.com"'

/**
 * The welcome email's HTML for one code: escaped in the text, encoded and escaped in the link. Pure. With `query`
 * (or no form named) it is the old admin's rendering, byte for byte; `fragment` changes the two links to the site
 * and nothing else. Throws if the template no longer holds them as expected, sooner than send the wrong link.
 */
export function welcomeEmailHtml(code: string, link: WelcomeLink = 'query'): string {
  if (link === 'query') return BEFORE_CODE + escapeHtml(code) + BETWEEN + escapeHtml(encodeURIComponent(code)) + AFTER_LINK
  if (!BETWEEN.endsWith(QUERY_LINK) || AFTER_LINK.split(BARE_SITE).length !== 2) throw new Error('The welcome email template no longer holds its two links to the site as expected.')
  const between = BETWEEN.slice(0, -QUERY_LINK.length) + FRAGMENT_LINK
  return BEFORE_CODE + escapeHtml(code) + between + escapeHtml(encodeURIComponent(code)) + AFTER_LINK.replace(BARE_SITE, CANONICAL_SITE)
}

export type WelcomeEmailOptions = SendMailOptions

/**
 * Sends the welcome email through the one guarded sender (src/mail/send.ts): the old admin's sender, reply-to,
 * subject, HTML and tag, and the code as the idempotency key, so a retry never sends it twice. `link` is how the
 * Shop Now link carries the code (the query unless told `fragment`: a Stripe code's). Never throws: a
 * send that cannot be made (no RESEND_API_KEY, the guard holding it, Resend refusing it, the network, the
 * deadline) is logged as a short reason, never the address or code.
 */
export function makeSendWelcomeEmail(options: WelcomeEmailOptions) {
  const send = makeSendMail(options)
  return async function sendWelcomeEmail(to: string, code: string, link: WelcomeLink = 'query'): Promise<void> {
    const result = await send({
      to,
      subject: WELCOME_SUBJECT,
      html: welcomeEmailHtml(code, link),
      idempotencyKey: `welcome-email/${code}`,
      tags: [{ name: 'category', value: 'marketing' }],
    })
    if (result.kind === 'off') console.warn('Welcome email: not sent, Resend is not configured')
    else if (result.kind === 'held') console.warn(`Welcome email: ${result.reason}`)
    else if (result.kind === 'failed') console.error(`Welcome email: ${result.reason}`)
  }
}

/** The live one. */
export const sendWelcomeEmail = makeSendWelcomeEmail({ env: process.env })
