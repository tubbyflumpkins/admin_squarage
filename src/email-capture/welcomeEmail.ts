import 'server-only'
import { pictureOrigin, WELCOME_LOGO_PATH } from '@/mail/pictures'
import { makeSendMail, type SendMailOptions } from '@/mail/send'
import { AFTER_LINK, BEFORE_CODE, BETWEEN } from './welcomeEmail.email'

/** The subject the old admin sends the welcome email with. */
export const WELCOME_SUBJECT = 'Welcome to Squarage! Your 10% discount is inside'

/** Text made safe inside HTML, attributes included. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
}

/**
 * How the Shop Now link carries the code, both to the website's products page, a page that exists (ruled in the
 * final fix wave: the old admin's link, `https://squarage.com/collections?discount=<code>`, went to a page the
 * website does not have). `query`: `https://www.squarage.com/products?discount=<code>`, for a code made in
 * Shopify. `fragment`: `https://www.squarage.com/products#discount=<code>`, for a code made at Stripe
 * (DISCOUNT_CODES=stripe): a fragment never reaches a server, a Referer or the page's data, the website reads
 * either form, and the host is the site's canonical one (every absolute address uses www; the bare host only
 * redirects to it). With `fragment` the footer's Website link takes www too; with `query` it stays as the old
 * admin's email has it.
 */
export type WelcomeLink = 'query' | 'fragment'

// The places of the generated template (welcomeEmail.email.ts, the old admin's rendering, never edited) an email
// sent now differs: the end of the part before the link's code (both forms), and the footer's link to the site
// (a Stripe code's only)
const OLD_LINK = 'href="https://squarage.com/collections?discount='
const QUERY_LINK = 'href="https://www.squarage.com/products?discount='
const FRAGMENT_LINK = 'href="https://www.squarage.com/products#discount='
const BARE_SITE = 'href="https://squarage.com"'
const CANONICAL_SITE = 'href="https://www.squarage.com"'
// The logo as the old admin's rendering names it, twice (the picture, and the head's preload of it)
const OLD_LOGO = 'https://admin.squarage.com/images/logo_main.png'

/**
 * The welcome email's HTML for one code: escaped in the text, encoded and escaped in the link. Pure. With `query`
 * (or no form named) it is the old admin's rendering, byte for byte, but for the host and path of the Shop Now
 * link; `fragment` changes that link and the footer's and nothing else. Throws if the template no longer holds
 * them as expected, sooner than send the wrong link.
 * `siteUrl` is the website's origin when it is set (pictureOrigin): the logo then loads from the website, which
 * serves the same file at the same path, and never from this app's host. Null, the logo's address is the old one.
 */
export function welcomeEmailHtml(code: string, link: WelcomeLink = 'query', siteUrl: string | null = null): string {
  if (!BETWEEN.endsWith(OLD_LINK) || AFTER_LINK.split(BARE_SITE).length !== 2) throw new Error('The welcome email template no longer holds its two links to the site as expected.')
  const before = BETWEEN.slice(0, -OLD_LINK.length)
  const html =
    link === 'query'
      ? BEFORE_CODE + escapeHtml(code) + before + QUERY_LINK + escapeHtml(encodeURIComponent(code)) + AFTER_LINK
      : BEFORE_CODE + escapeHtml(code) + before + FRAGMENT_LINK + escapeHtml(encodeURIComponent(code)) + AFTER_LINK.replace(BARE_SITE, CANONICAL_SITE)
  if (siteUrl === null) return html
  // Only in the template's own parts: a code can never hold the address (it is escaped)
  if ((BEFORE_CODE + BETWEEN + AFTER_LINK).split(OLD_LOGO).length !== 3) throw new Error('The welcome email template no longer holds its logo twice as expected.')
  return html.split(OLD_LOGO).join(escapeHtml(`${siteUrl}${WELCOME_LOGO_PATH}`))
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
      html: welcomeEmailHtml(code, link, pictureOrigin(options.env)),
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
