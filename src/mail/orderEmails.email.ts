// The customer's emails: the order confirmation, the shipped notice, the three a status can send (in production,
// built, ready for pickup) and the receipt. Pure functions from plain data to
// { subject, html, text }, never a database row. An email template (*.email.ts): HTML for mail clients, never
// rendered in the app, so the kit rule skips its markup, and so it imports nothing (the rule refuses an import
// here): the few helpers it needs are its own.
//
// Look: the site's, quiet. Cream ground, near-black words, the orange for one button. One column of at most 600
// px, tables for layout, system fonts, rounded corners and thin gray lines. The only pictures are the wordmark
// and the products' photos. Short sentences, no em dashes, and no promise of a date or a number of days: the
// owner writes any lead time himself, through `note` (a paragraph under the greeting, unset for now).

/**
 * The wordmark's address when none is given: a picture, because mail programs do not load the site's fonts. A sent
 * order email is given the website's (wordmarkOf, src/mail/pictures.ts), so this one, on this app's own host, is
 * only ever in a test send or a preview made while the website's address is not set.
 */
export const WORDMARK_URL = 'https://admin.squarage.com/images/email/wordmark.png'

export type EmailLine = {
  title: string
  /** The variant's title, or '' */
  variantTitle: string
  quantity: number
  unitCents: number
  lineCents: number
  /** The photo frozen on the order's line, or null */
  imageSrc: string | null
}

export type ConfirmationData = {
  number: number
  customerName: string
  lines: EmailLine[]
  subtotalCents: number
  discountCents: number
  shippingCents: number
  /** The delivery choice's label, "Standard", or null */
  shippingLabel: string | null
  taxCents: number
  /** What Stripe took */
  totalCents: number
  delivery: 'shipping' | 'local_delivery' | 'pickup'
  /** Where it goes (shipping and local delivery): the name and the address as lines of text */
  shipTo: { name: string; address: string } | null
  orderUrl: string
  /** Optional: a paragraph under the greeting (lead times and the like), written by the owner. Unset for now. */
  note?: string | null
  wordmarkUrl?: string
  /** The Emails tab's preview only: a line's photo may be a path on this app. Never set for an email that is sent. */
  preview?: boolean
}

export type ShippedData = {
  number: number
  customerName: string
  carrier: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  lines: EmailLine[]
  orderUrl: string
  wordmarkUrl?: string
  /** The Emails tab's preview only (see ConfirmationData) */
  preview?: boolean
}

export type RenderedEmail = { subject: string; html: string; text: string }

const INK = '#1f1d1a'
const MUTED = '#6f6a62'
const LINE = '#e6dfd4'
const ORANGE = '#ff962d'
const FONT = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"

/** Text made safe inside HTML, attributes included. */
export function escapeEmailHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')
}
const esc = escapeEmailHtml

/**
 * An address that may be put in a link or a picture, or '': `https:` only, and `http:` only for this machine
 * (localhost, 127.0.0.1, [::1]). A site path (`/images/x.png`) counts only when `sitePath` says so: the Emails
 * tab's own preview, which loads from this app; a real email never has one (a path is a dead link in a mail
 * program). Nothing with a quote, an angle bracket or white space in it, and never `javascript:`, `data:` or `//host`.
 */
function webAddress(value: string | null | undefined, sitePath = false): string {
  const text = (value ?? '').trim()
  if (/^https:\/\/[^\s"'<>]+$/i.test(text)) return text
  if (/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#][^\s"'<>]*)?$/i.test(text)) return text
  if (sitePath && /^\/(?!\/)[^\s"'<>]*$/.test(text)) return text
  return ''
}

/** A line of text with no line break in it (a subject). */
function oneLine(text: string): string {
  return text.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/** Dollars as "$1,234.50". */
export function emailMoney(cents: number): string {
  const sign = cents < 0 ? '-' : ''
  const whole = Math.abs(Math.round(cents))
  const dollars = Math.floor(whole / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  return `${sign}$${dollars}.${(whole % 100).toString().padStart(2, '0')}`
}

/** An order's number as it is written everywhere: "#0102", at least four digits (orderNumber in src/orders/order.ts; this file imports nothing). */
export const orderNo = (number: number) => `#${String(number).padStart(4, '0')}`

const firstName = (name: string) => oneLine(name).split(' ')[0] ?? ''
const greeting = (name: string) => (firstName(name) === '' ? 'Hi,' : `Hi ${firstName(name)},`)
const paragraphs = (text: string) => text.split(/\n{2,}/).map((part) => part.trim()).filter(Boolean)

function paragraph(html: string, extra = ''): string {
  return `<p style="margin:0 0 16px;font-size:16px;line-height:24px;color:${INK};${extra}">${html}</p>`
}

function button(label: string, href: string): string {
  const to = webAddress(href)
  if (to === '') return ''
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin:8px 0 8px"><tbody><tr><td style="border-radius:999px;background-color:${ORANGE}"><a href="${esc(to)}" target="_blank" style="display:inline-block;padding:13px 28px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:600;color:${INK};text-decoration:none;border-radius:999px">${esc(label)}</a></td></tr></tbody></table>`
}

/** A plain underlined link for the second action of an email: the orange is for one button only. */
function quietLink(label: string, href: string): string {
  const to = webAddress(href)
  if (to === '') return ''
  return `<p style="margin:8px 0 24px;font-family:${FONT};font-size:15px;line-height:22px"><a href="${esc(to)}" target="_blank" style="color:${INK};text-decoration:underline">${esc(label)}</a></p>`
}

function head(wordmarkUrl: string | undefined, preview: boolean): string {
  // A path on this app is taken only by the tab's preview; anything else that is not a web address falls back to the default
  const src = webAddress(wordmarkUrl, preview) || WORDMARK_URL
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%"><tbody><tr><td style="padding:28px 0 20px">
<img src="${esc(src)}" alt="Squarage" width="240" height="30" style="display:block;border:0;outline:none;text-decoration:none;width:240px;height:30px"/>
<div style="margin:8px 0 0;font-family:${FONT};font-size:13px;line-height:16px;letter-spacing:2px;text-transform:uppercase;color:${MUTED}">Studio</div>
</td></tr></tbody></table>`
}

function itemRows(lines: EmailLine[], sitePath: boolean): string {
  // The photo column is there only when some line has a photo
  const photos = lines.some((line) => webAddress(line.imageSrc, sitePath) !== '')
  const rows = lines.map((line) => {
    const photo = webAddress(line.imageSrc, sitePath)
    const picture = photo === '' ? '' : `<img src="${esc(photo)}" alt="" width="64" height="64" style="display:block;border:0;width:64px;height:64px;object-fit:cover;border-radius:8px;background-color:#f1ebe1"/>`
    const detail = [line.variantTitle.trim(), `Quantity ${line.quantity}`].filter(Boolean).join(' · ')
    return `<tr>
${photos ? `<td width="64" valign="top" style="padding:14px 14px 14px 0;border-top:1px solid ${LINE}">${picture}</td>` : ''}
<td valign="top" style="padding:14px 0;border-top:1px solid ${LINE};font-family:${FONT};font-size:15px;line-height:22px;color:${INK}">${esc(line.title)}<div style="font-size:13px;line-height:20px;color:${MUTED}">${esc(detail)}</div></td>
<td valign="top" align="right" style="padding:14px 0 14px 14px;border-top:1px solid ${LINE};font-family:${FONT};font-size:15px;line-height:22px;color:${INK};white-space:nowrap">${esc(emailMoney(line.lineCents))}</td>
</tr>`
  })
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 8px"><tbody>${rows.join('')}</tbody></table>`
}

function totalRows(rows: { label: string; amount: string; strong?: boolean }[]): string {
  const cells = rows.map((row, at) => {
    const weight = row.strong ? 'font-weight:700;' : ''
    const top = at === 0 || row.strong ? `border-top:1px solid ${LINE};` : ''
    const pad = row.strong ? '12px 0 0' : at === 0 ? '12px 0 4px' : '4px 0'
    return `<tr><td style="padding:${pad};${top}font-family:${FONT};font-size:15px;line-height:22px;color:${row.strong ? INK : MUTED};${weight}">${esc(row.label)}</td><td align="right" style="padding:${pad};${top}font-family:${FONT};font-size:15px;line-height:22px;color:${INK};white-space:nowrap;${weight}">${esc(row.amount)}</td></tr>`
  })
  return `<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 24px"><tbody>${cells.join('')}</tbody></table>`
}

function addressBlock(heading: string, lines: string[]): string {
  const body = lines.map((line) => esc(line)).join('<br/>')
  return `<div style="margin:0 0 24px;padding:16px 18px;border:1px solid ${LINE};border-radius:12px;font-family:${FONT};font-size:15px;line-height:22px;color:${INK}"><div style="margin:0 0 4px;font-size:13px;line-height:18px;color:${MUTED}">${esc(heading)}</div>${body}</div>`
}

function page(title: string, wordmarkUrl: string | undefined, preview: boolean, body: string): string {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/><meta name="x-apple-disable-message-reformatting"/><title>${esc(title)}</title></head>
<body style="margin:0;padding:0;background-color:#fffaf4;color:${INK}">
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="background-color:#fffaf4"><tbody><tr><td align="center" style="padding:0 20px">
<table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="max-width:600px"><tbody><tr><td style="font-family:${FONT}">
${head(wordmarkUrl, preview)}
${body}
<div style="margin:8px 0 0;padding:20px 0 32px;border-top:1px solid ${LINE};font-family:${FONT};font-size:13px;line-height:20px;color:${MUTED}">Reply to this email and it reaches the studio.<br/>Squarage Studio</div>
</td></tr></tbody></table>
</td></tr></tbody></table>
</body></html>`
}

function lineText(line: EmailLine): string {
  const detail = [line.variantTitle.trim(), `Quantity ${line.quantity}`].filter(Boolean).join(', ')
  return `${oneLine(line.title)} (${detail}) ${emailMoney(line.lineCents)}`
}

const addressLines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)

/** The order confirmation. */
export function confirmationEmail(data: ConfirmationData): RenderedEmail {
  const subject = oneLine(`Your Squarage order ${orderNo(data.number)}`)
  const note = typeof data.note === 'string' ? paragraphs(data.note) : []
  const totals = [
    { label: 'Subtotal', amount: emailMoney(data.subtotalCents) },
    ...(data.discountCents > 0 ? [{ label: 'Discount', amount: `-${emailMoney(data.discountCents)}` }] : []),
    { label: data.shippingLabel && data.delivery !== 'pickup' ? `Shipping (${oneLine(data.shippingLabel)})` : 'Shipping', amount: data.shippingCents === 0 ? 'Free' : emailMoney(data.shippingCents) },
    { label: 'Tax', amount: emailMoney(data.taxCents) },
    { label: 'Total', amount: emailMoney(data.totalCents), strong: true },
  ]
  const placeLines = data.shipTo === null ? [] : [oneLine(data.shipTo.name), ...addressLines(data.shipTo.address)].filter(Boolean)
  const placeHeading = data.delivery === 'local_delivery' ? 'Local delivery to' : 'Shipping to'
  const delivery =
    data.delivery === 'pickup'
      ? addressBlock('Pickup', ['This is a pickup order.', 'The studio will write to you when it is ready.'])
      : placeLines.length > 0
        ? addressBlock(placeHeading, placeLines)
        : ''
  const body = `<h1 style="margin:0 0 4px;font-family:${FONT};font-size:28px;line-height:34px;font-weight:600;color:${INK}">Thank you</h1>
<p style="margin:0 0 24px;font-family:${FONT};font-size:15px;line-height:22px;color:${MUTED}">Order ${orderNo(data.number)}</p>
${paragraph(esc(greeting(data.customerName)))}
${paragraph('We have your order. Thank you for choosing Squarage.')}
${note.map((part) => paragraph(esc(part))).join('\n')}
${itemRows(data.lines, data.preview === true)}
${totalRows(totals)}
${delivery}
${button('View your order', data.orderUrl)}`
  const text = [
    'Thank you',
    `Order ${orderNo(data.number)}`,
    '',
    greeting(data.customerName),
    '',
    'We have your order. Thank you for choosing Squarage.',
    ...(note.length > 0 ? ['', note.join('\n\n')] : []),
    '',
    ...data.lines.map(lineText),
    '',
    ...totals.map((row) => `${row.label}: ${row.amount}`),
    '',
    ...(data.delivery === 'pickup' ? ['Pickup', 'This is a pickup order. The studio will write to you when it is ready.'] : placeLines.length > 0 ? [placeHeading, ...placeLines] : []),
    '',
    ...(webAddress(data.orderUrl) === '' ? [] : [`View your order: ${webAddress(data.orderUrl)}`, '']),
    'Reply to this email and it reaches the studio.',
    'Squarage Studio',
  ].join('\n')
  return { subject, html: page(subject, data.wordmarkUrl, data.preview === true, body), text }
}

/** The shipped notice. */
export function shippedEmail(data: ShippedData): RenderedEmail {
  const subject = oneLine(`Your Squarage order ${orderNo(data.number)} has shipped`)
  const carrier = oneLine(data.carrier ?? '')
  const tracking = oneLine(data.trackingNumber ?? '')
  const facts = [carrier === '' ? '' : `Carrier: ${carrier}`, tracking === '' ? '' : `Tracking number: ${tracking}`].filter(Boolean)
  const trackTo = webAddress(data.trackingUrl)
  const body = `<h1 style="margin:0 0 4px;font-family:${FONT};font-size:28px;line-height:34px;font-weight:600;color:${INK}">It is on its way</h1>
<p style="margin:0 0 24px;font-family:${FONT};font-size:15px;line-height:22px;color:${MUTED}">Order ${orderNo(data.number)}</p>
${paragraph(esc(greeting(data.customerName)))}
${paragraph('Your order has shipped.')}
${facts.length === 0 ? '' : `<div style="margin:0 0 16px;padding:16px 18px;border:1px solid ${LINE};border-radius:12px;font-family:${FONT};font-size:15px;line-height:22px;color:${INK}">${facts.map((fact) => esc(fact)).join('<br/>')}</div>`}
${trackTo === '' ? '' : button('Track your package', trackTo)}
<div style="height:16px;line-height:16px">&nbsp;</div>
<p style="margin:0 0 4px;font-family:${FONT};font-size:13px;line-height:18px;color:${MUTED}">In your order</p>
${itemRows(data.lines, data.preview === true)}
${quietLink('View your order', data.orderUrl)}`
  const text = [
    'It is on its way',
    `Order ${orderNo(data.number)}`,
    '',
    greeting(data.customerName),
    '',
    'Your order has shipped.',
    '',
    ...facts,
    ...(trackTo === '' ? [] : [`Track your package: ${trackTo}`]),
    '',
    'In your order',
    ...data.lines.map(lineText),
    '',
    ...(webAddress(data.orderUrl) === '' ? [] : [`View your order: ${webAddress(data.orderUrl)}`, '']),
    'Reply to this email and it reaches the studio.',
    'Squarage Studio',
  ].join('\n')
  return { subject, html: page(subject, data.wordmarkUrl, data.preview === true, body), text }
}

/** What the three status emails share: whose order, and its page. */
export type StatusEmailData = {
  number: number
  customerName: string
  orderUrl: string
  wordmarkUrl?: string
  /** The Emails tab's preview only (see ConfirmationData) */
  preview?: boolean
}
export type BuiltData = StatusEmailData & { delivery: 'shipping' | 'local_delivery' | 'pickup' }
/** `textNumber`: the studio's number for texts as it is shown ("(310) 555-0100"), or null when none is set: the email then asks for a reply only. */
export type ReadyData = StatusEmailData & { textNumber: string | null }

/** A short note about where the order stands: a heading, the order's number, a greeting, a few sentences, and the way to its page. No date is promised. */
function statusEmail(data: StatusEmailData, subject: string, heading: string, sentences: string[]): RenderedEmail {
  const title = oneLine(subject)
  const body = `<h1 style="margin:0 0 4px;font-family:${FONT};font-size:28px;line-height:34px;font-weight:600;color:${INK}">${esc(heading)}</h1>
<p style="margin:0 0 24px;font-family:${FONT};font-size:15px;line-height:22px;color:${MUTED}">Order ${orderNo(data.number)}</p>
${paragraph(esc(greeting(data.customerName)))}
${sentences.map((sentence) => paragraph(esc(sentence))).join('\n')}
${button('View your order', data.orderUrl)}
<div style="height:16px;line-height:16px">&nbsp;</div>`
  const text = [
    heading,
    `Order ${orderNo(data.number)}`,
    '',
    greeting(data.customerName),
    '',
    ...sentences.flatMap((sentence) => [sentence, '']),
    ...(webAddress(data.orderUrl) === '' ? [] : [`View your order: ${webAddress(data.orderUrl)}`, '']),
    'Reply to this email and it reaches the studio.',
    'Squarage Studio',
  ].join('\n')
  return { subject: title, html: page(title, data.wordmarkUrl, data.preview === true, body), text }
}

/** In production: the build has started. */
export function inProductionEmail(data: StatusEmailData): RenderedEmail {
  return statusEmail(data, `Your Squarage order ${orderNo(data.number)} is in production`, 'We have started', ['We have started building your order.', 'We will write again when it is ready.'])
}

/** Built: what comes next depends on how the order gets to the customer. */
export function builtEmail(data: BuiltData): RenderedEmail {
  const next = data.delivery === 'shipping' ? ['Next we pack it and send it.', 'You will get the tracking when it ships.'] : ['We will write soon to arrange the handover.']
  return statusEmail(data, `Your Squarage order ${orderNo(data.number)} is built`, 'It is built', ['Your order is built.', ...next])
}

/** Ready for pickup: no address is written. It asks for a reply, or a text when the studio's number is set, to pick a time. */
export function readyForPickupEmail(data: ReadyData): RenderedEmail {
  const number = oneLine(data.textNumber ?? '')
  const ask = number === '' ? 'Reply to this email to pick a time.' : `Reply to this email or text us at ${number} to pick a time.`
  return statusEmail(data, `Your Squarage order ${orderNo(data.number)} is ready for pickup`, 'Ready for pickup', ['Your order is ready.', ask])
}

export type ReceiptData = {
  number: number
  customerName: string
  lines: EmailLine[]
  subtotalCents: number
  discountCents: number
  shippingCents: number
  /** The delivery choice's label, "Standard", or null */
  shippingLabel: string | null
  taxCents: number
  /** What was paid, or what is due on an order not paid yet */
  totalCents: number
  delivery: 'shipping' | 'local_delivery' | 'pickup'
  /** How it was paid, in words: "Paid Dec 5, 2026 in cash", "Refunded". Not read on an order that is not paid */
  paidWords: string
  /** Not paid yet: the total is what is due */
  unpaid: boolean
  /** What was refunded of it, in cents (0 for none): said on its own line unless `paidWords` says all of it was */
  refundedCents: number
  orderUrl: string
  wordmarkUrl?: string
  /** The Emails tab's preview only (see ConfirmationData) */
  preview?: boolean
}

/** The receipt, sent when the office presses Email the receipt: the items, the sums, and how it was paid, or what is due when it is not. */
export function receiptEmail(data: ReceiptData): RenderedEmail {
  const subject = oneLine(`Your Squarage receipt, order ${orderNo(data.number)}`)
  const totals = [
    { label: 'Subtotal', amount: emailMoney(data.subtotalCents) },
    ...(data.discountCents > 0 ? [{ label: 'Discount', amount: `-${emailMoney(data.discountCents)}` }] : []),
    { label: data.shippingLabel && data.delivery !== 'pickup' ? `Shipping (${oneLine(data.shippingLabel)})` : 'Shipping', amount: emailMoney(data.shippingCents) },
    { label: 'Tax', amount: emailMoney(data.taxCents) },
    { label: data.unpaid ? 'Total due' : 'Total', amount: emailMoney(data.totalCents), strong: true },
  ]
  const paid = oneLine(data.paidWords)
  const money = data.unpaid
    ? [`Not paid yet. Total due ${emailMoney(data.totalCents)}.`]
    : [paid === '' ? '' : `${paid}.`, data.refundedCents > 0 && paid !== 'Refunded' ? `Refunded ${emailMoney(data.refundedCents)}.` : ''].filter(Boolean)
  const intro = `Here is your receipt for order ${orderNo(data.number)}.`
  const body = `<h1 style="margin:0 0 4px;font-family:${FONT};font-size:28px;line-height:34px;font-weight:600;color:${INK}">Your receipt</h1>
<p style="margin:0 0 24px;font-family:${FONT};font-size:15px;line-height:22px;color:${MUTED}">Order ${orderNo(data.number)}</p>
${paragraph(esc(greeting(data.customerName)))}
${paragraph(esc(intro))}
${itemRows(data.lines, data.preview === true)}
${totalRows(totals)}
${money.map((line) => paragraph(esc(line))).join('\n')}
${button('View your order', data.orderUrl)}
<div style="height:16px;line-height:16px">&nbsp;</div>`
  const text = [
    'Your receipt',
    `Order ${orderNo(data.number)}`,
    '',
    greeting(data.customerName),
    '',
    intro,
    '',
    ...data.lines.map(lineText),
    '',
    ...totals.map((row) => `${row.label}: ${row.amount}`),
    '',
    ...money,
    '',
    ...(webAddress(data.orderUrl) === '' ? [] : [`View your order: ${webAddress(data.orderUrl)}`, '']),
    'Reply to this email and it reaches the studio.',
    'Squarage Studio',
  ].join('\n')
  return { subject, html: page(subject, data.wordmarkUrl, data.preview === true, body), text }
}

