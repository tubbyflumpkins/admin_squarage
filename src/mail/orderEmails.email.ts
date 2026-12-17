// The customer's emails: the order confirmation and the shipped notice. Pure functions from plain data to
// { subject, html, text }, never a database row. An email template (*.email.ts): HTML for mail clients, never
// rendered in the app, so the kit rule skips its markup, and so it imports nothing (the rule refuses an import
// here): the few helpers it needs are its own.
//
// Look: the site's, quiet. Cream ground, near-black words, the orange for one button. One column of at most 600
// px, tables for layout, system fonts, rounded corners and thin gray lines. The only pictures are the wordmark
// and the products' photos. Short sentences, no em dashes, and no promise of a date or a number of days: the
// owner writes any lead time himself, through `note` (a paragraph under the greeting, unset for now).

/** The wordmark's address when none is given: a picture, because mail programs do not load the site's fonts. */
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
  const subject = oneLine(`Your Squarage order #${data.number}`)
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
<p style="margin:0 0 24px;font-family:${FONT};font-size:15px;line-height:22px;color:${MUTED}">Order #${data.number}</p>
${paragraph(esc(greeting(data.customerName)))}
${paragraph('We have your order. Thank you for choosing Squarage.')}
${note.map((part) => paragraph(esc(part))).join('\n')}
${itemRows(data.lines, data.preview === true)}
${totalRows(totals)}
${delivery}
${button('View your order', data.orderUrl)}`
  const text = [
    'Thank you',
    `Order #${data.number}`,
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
  const subject = oneLine(`Your Squarage order #${data.number} has shipped`)
  const carrier = oneLine(data.carrier ?? '')
  const tracking = oneLine(data.trackingNumber ?? '')
  const facts = [carrier === '' ? '' : `Carrier: ${carrier}`, tracking === '' ? '' : `Tracking number: ${tracking}`].filter(Boolean)
  const trackTo = webAddress(data.trackingUrl)
  const body = `<h1 style="margin:0 0 4px;font-family:${FONT};font-size:28px;line-height:34px;font-weight:600;color:${INK}">It is on its way</h1>
<p style="margin:0 0 24px;font-family:${FONT};font-size:15px;line-height:22px;color:${MUTED}">Order #${data.number}</p>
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
    `Order #${data.number}`,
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
