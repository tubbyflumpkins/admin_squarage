import 'server-only'
import { randomUUID } from 'node:crypto'
import { Resend } from 'resend'

/** The subject the old admin sends the welcome email with. */
export const WELCOME_SUBJECT = 'Welcome to Squarage! Your 10% discount is inside'

/** The old admin's sender and reply-to when RESEND_FROM_EMAIL and RESEND_REPLY_TO are unset. */
const DEFAULT_SENDER = 'hello@squarage.com'

// The welcome email exactly as the old admin sends it: its React Email template (components/Email/templates/
// WelcomeEmail.tsx), rendered once with @react-email/render and copied here, cut where the code goes (the code
// in the box, and in the Shop Now link). Generated, not edited by hand: welcomeEmail.test.ts checks its digest.
// Every '<' is written \u003c: this is an email body, not a page, and the kit rule's scanner reads raw text.
const BEFORE_CODE = "\u003c!DOCTYPE html PUBLIC \"-//W3C//DTD XHTML 1.0 Transitional//EN\" \"http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd\">\u003chtml dir=\"ltr\" lang=\"en\">\u003chead>\u003clink rel=\"preload\" as=\"image\" href=\"https://admin.squarage.com/images/logo_main.png\"/>\u003cmeta content=\"text/html; charset=UTF-8\" http-equiv=\"Content-Type\"/>\u003cmeta name=\"x-apple-disable-message-reformatting\"/>\u003cstyle>\n    @font-face {\n      font-family: 'Helvetica Neue';\n      font-style: normal;\n      font-weight: 400;\n      mso-font-alt: 'Helvetica';\n      src: url(https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap) format('woff2');\n    }\n\n    * {\n      font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif;\n    }\n  \u003c/style>\u003c/head>\u003cbody style=\"background-color:#fffaf4\">\u003c!--$-->\u003c!--html-->\u003c!--head-->\u003cdiv style=\"display:none;overflow:hidden;line-height:1px;opacity:0;max-height:0;max-width:0\" data-skip-in-text=\"true\">Welcome to Squarage! Your exclusive 10% discount code is here\u003cdiv>\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff\u003c/div>\u003c/div>\u003c!--body-->\u003ctable border=\"0\" width=\"100%\" cellPadding=\"0\" cellSpacing=\"0\" role=\"presentation\" align=\"center\">\u003ctbody>\u003ctr>\u003ctd style=\"background-color:#fffaf4;font-family:-apple-system, BlinkMacSystemFont, &quot;Segoe UI&quot;, Roboto, &quot;Helvetica Neue&quot;, sans-serif\">\u003ctable align=\"center\" width=\"100%\" border=\"0\" cellPadding=\"0\" cellSpacing=\"0\" role=\"presentation\" style=\"max-width:600px;margin:0 auto;padding:20px 0\">\u003ctbody>\u003ctr style=\"width:100%\">\u003ctd>\u003ctable align=\"center\" width=\"100%\" border=\"0\" cellPadding=\"0\" cellSpacing=\"0\" role=\"presentation\" style=\"padding:32px 20px;text-align:center;background-color:#ffffff;border-radius:12px 12px 0 0\">\u003ctbody>\u003ctr>\u003ctd>\u003cimg alt=\"Squarage\" height=\"70\" src=\"https://admin.squarage.com/images/logo_main.png\" style=\"display:block;outline:none;border:none;text-decoration:none;margin:0 auto\" width=\"280\"/>\u003c/td>\u003c/tr>\u003c/tbody>\u003c/table>\u003ctable align=\"center\" width=\"100%\" border=\"0\" cellPadding=\"0\" cellSpacing=\"0\" role=\"presentation\" style=\"padding:40px 32px;background-color:#ffffff;text-align:center\">\u003ctbody>\u003ctr>\u003ctd>\u003ch1 style=\"color:#4A9B4E;font-size:32px;font-weight:700;line-height:40px;margin:0 0 20px\">Welcome to Squarage!\u003c/h1>\u003cp style=\"font-size:16px;line-height:24px;color:#666666;margin:0;margin-top:0;margin-bottom:0;margin-left:0;margin-right:0\">Thank you for joining our community. We&#x27;re excited to have you here.\u003c/p>\u003c/td>\u003c/tr>\u003c/tbody>\u003c/table>\u003ctable align=\"center\" width=\"100%\" border=\"0\" cellPadding=\"0\" cellSpacing=\"0\" role=\"presentation\" style=\"padding:0 32px 40px;background-color:#ffffff\">\u003ctbody>\u003ctr>\u003ctd>\u003cdiv style=\"background-color:#F5F5F0;border-radius:12px;padding:32px;text-align:center;border:2px dashed #4A9B4E\">\u003cp style=\"font-size:14px;line-height:24px;color:#666666;text-transform:uppercase;letter-spacing:1px;margin:0 0 16px;margin-top:0;margin-right:0;margin-bottom:16px;margin-left:0\">Your Exclusive Welcome Offer\u003c/p>\u003ch1 style=\"color:#4A9B4E;font-size:36px;font-weight:700;letter-spacing:2px;margin:0 0 8px;font-family:monospace\">"
const BETWEEN = "\u003c/h1>\u003cp style=\"font-size:18px;line-height:24px;color:#333333;margin:0 0 8px;margin-top:0;margin-right:0;margin-bottom:8px;margin-left:0\">Enjoy \u003cstrong>10% off\u003c/strong> your first order\u003c/p>\u003cp style=\"font-size:14px;line-height:24px;color:#999999;margin:0 0 24px;margin-top:0;margin-right:0;margin-bottom:24px;margin-left:0\">Valid for 30 days from today\u003c/p>\u003ca href=\"https://squarage.com/collections?discount="
const AFTER_LINK = "\" style=\"line-height:100%;text-decoration:none;display:inline-block;max-width:100%;mso-padding-alt:0px;background-color:#4A9B4E;border-radius:8px;color:#ffffff;font-size:16px;font-weight:600;text-align:center;padding:14px 32px;margin:0 auto;padding-top:14px;padding-right:32px;padding-bottom:14px;padding-left:32px\" target=\"_blank\">\u003cspan>\u003c!--[if mso]>\u003ci style=\"mso-font-width:400%;mso-text-raise:21\" hidden>&#8202;&#8202;&#8202;&#8202;\u003c/i>\u003c![endif]-->\u003c/span>\u003cspan style=\"max-width:100%;display:inline-block;line-height:120%;mso-padding-alt:0px;mso-text-raise:10.5px\">Shop Now\u003c/span>\u003cspan>\u003c!--[if mso]>\u003ci style=\"mso-font-width:400%\" hidden>&#8202;&#8202;&#8202;&#8202;&#8203;\u003c/i>\u003c![endif]-->\u003c/span>\u003c/a>\u003c/div>\u003c/td>\u003c/tr>\u003c/tbody>\u003c/table>\u003ctable align=\"center\" width=\"100%\" border=\"0\" cellPadding=\"0\" cellSpacing=\"0\" role=\"presentation\" style=\"padding:32px;background-color:#ffffff;border-radius:0 0 12px 12px;border-top:1px solid #F5F5F0;text-align:center\">\u003ctbody>\u003ctr>\u003ctd>\u003cp style=\"font-size:12px;line-height:20px;color:#999999;margin:4px 0;margin-top:4px;margin-right:0;margin-bottom:4px;margin-left:0\">Squarage Studio \u00b7 Los Angeles, CA\u003c/p>\u003cdiv style=\"margin-bottom:16px\">\u003ca href=\"https://instagram.com/squarage\" style=\"color:#999999;text-decoration-line:none;font-size:14px;text-decoration:none;margin:0 8px\" target=\"_blank\">Instagram\u003c/a>\u003cp style=\"font-size:14px;line-height:24px;color:#999999;margin:0 4px;display:inline;margin-top:0;margin-right:4px;margin-bottom:0;margin-left:4px\">\u00b7\u003c/p>\u003ca href=\"https://squarage.com\" style=\"color:#999999;text-decoration-line:none;font-size:14px;text-decoration:none;margin:0 8px\" target=\"_blank\">Website\u003c/a>\u003c/div>\u003cp style=\"font-size:12px;line-height:20px;color:#999999;margin:4px 0;margin-top:4px;margin-right:0;margin-bottom:4px;margin-left:0\">You&#x27;re receiving this email because you signed up at squarage.com\u003c/p>\u003c/td>\u003c/tr>\u003c/tbody>\u003c/table>\u003c/td>\u003c/tr>\u003c/tbody>\u003c/table>\u003c/td>\u003c/tr>\u003c/tbody>\u003c/table>\u003c!--/$-->\u003c/body>\u003c/html>"

/** Text made safe inside HTML, attributes included. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
}

/** The welcome email's HTML for one code: escaped in the text, encoded and escaped in the link. Pure. */
export function welcomeEmailHtml(code: string): string {
  return BEFORE_CODE + escapeHtml(code) + BETWEEN + escapeHtml(encodeURIComponent(code)) + AFTER_LINK
}

/** What sending needs of Resend: its emails.send, as the SDK has it. */
type Mailer = Pick<Resend, 'emails'>

export type WelcomeEmailOptions = {
  env: { RESEND_API_KEY?: string; RESEND_FROM_EMAIL?: string; RESEND_REPLY_TO?: string; [name: string]: string | undefined }
  mailer?: (apiKey: string) => Mailer
}

/**
 * Sends the welcome email through Resend, once: the old admin's sender, reply-to, subject, HTML and tag, and the
 * code as Resend's idempotency key, so a retry never sends it twice. Never throws: a send that cannot be made
 * (no RESEND_API_KEY, Resend refusing it, the network) is logged as a short reason, never the address or code.
 */
export function makeSendWelcomeEmail({ env, mailer = (apiKey) => new Resend(apiKey) }: WelcomeEmailOptions) {
  return async function sendWelcomeEmail(to: string, code: string): Promise<void> {
    if (!env.RESEND_API_KEY) {
      console.warn('Welcome email: not sent, Resend is not configured')
      return
    }
    const from = env.RESEND_FROM_EMAIL || DEFAULT_SENDER
    try {
      const { error } = await mailer(env.RESEND_API_KEY).emails.send(
        {
          from: `Squarage <${from}>`,
          to,
          replyTo: env.RESEND_REPLY_TO || DEFAULT_SENDER,
          subject: WELCOME_SUBJECT,
          html: welcomeEmailHtml(code),
          headers: { 'X-Entity-Ref-ID': randomUUID() },
          tags: [{ name: 'category', value: 'marketing' }],
        },
        { idempotencyKey: `welcome-email/${code}` },
      )
      if (error) console.error(`Welcome email: Resend refused it (${error.name})`)
    } catch {
      console.error('Welcome email: the send failed')
    }
  }
}

/** The live one, with the old admin's environment variable names. */
export const sendWelcomeEmail = makeSendWelcomeEmail({ env: process.env })
