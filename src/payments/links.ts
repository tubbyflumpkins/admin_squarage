import { z } from 'zod'
import { dayOfInstant, compareDays, type Day } from '@/kit/days'
import { safeHttpUrl } from '@/lib/url'
import { MAX_ORDER_CENTS, TOO_MUCH } from '@/orders/money'

// Labs' customer links (labs' `shared_designs`, read only: admin never writes it). A link is the rows that
// share a token, one row per option. Pure and client-safe: the reads are linkQueries.ts, the write the
// addLinkToOrders action. A link's customer name is shown to admins on the Orders page and goes nowhere else.

/** How many links the Orders page's card shows before Show all. */
export const LINKS_SHOWN = 5

export type LinkState = 'paid' | 'open' | 'revoked'

/** One row of shared_designs as the list reads it: never svg_preview, design or render. */
export type LinkListRow = {
  token: string
  optionNumber: number
  status: string
  customerName: string
  priceCents: unknown
  variant: string
  finish: string
  createdAt: Date
  /** The order that carries the link's token, if one does. */
  orderId: string | null
  orderNumber: number | null
}

export type LinkOption = { number: number; variant: string; finish: string; priceCents: number | null; state: LinkState }

/** One link as the Orders page lists it. */
export type CustomLink = {
  token: string
  customerName: string
  state: LinkState
  /** The day its first option was made, in the studio's time. */
  createdDay: Day
  options: LinkOption[]
  order: { id: string; number: number } | null
}

/** A row's own state: labs writes open, paid or revoked; anything else is taken as closed. */
const rowState = (status: string): LinkState => (status === 'paid' || status === 'open' ? status : 'revoked')

/** A link is paid when any option is (labs closes the others then), else open when any is, else revoked. */
export function linkStateOf(statuses: readonly string[]): LinkState {
  const states = statuses.map(rowState)
  if (states.includes('paid')) return 'paid'
  return states.includes('open') ? 'open' : 'revoked'
}

const DIGITS = /^\d+$/

/**
 * Cents, from whatever shape a price comes in: a whole number of cents from zero (an integer column), the
 * same as text (a numeric or bigint column, which the driver hands back as text) or a bigint. Anything else,
 * dollars with a decimal point, a negative, a sign, a space, is null: refused, never rounded. The one place a
 * link's money is converted.
 */
export function centsOf(value: unknown): number | null {
  let cents: number
  if (typeof value === 'number') cents = value
  else if (typeof value === 'bigint') cents = Number(value)
  else if (typeof value === 'string' && DIGITS.test(value)) cents = Number(value)
  else return null
  return Number.isSafeInteger(cents) && cents >= 0 ? cents : null
}

/** Rows of every link, as listCustomLinks reads them, grouped by token: newest link first, options by number. */
export function groupLinks(rows: readonly LinkListRow[]): CustomLink[] {
  const byToken = new Map<string, LinkListRow[]>()
  for (const row of rows) byToken.set(row.token, [...(byToken.get(row.token) ?? []), row])
  const links = [...byToken.values()].map((group) => {
    const sorted = [...group].sort((a, b) => a.optionNumber - b.optionNumber)
    // Labs copies the name to every option still live; a revoked one may hold an older one
    const named = sorted.find((row) => rowState(row.status) !== 'revoked') ?? sorted[0]
    const first = Math.min(...sorted.map((row) => row.createdAt.getTime()))
    const newest = Math.max(...sorted.map((row) => row.createdAt.getTime()))
    const ordered = sorted.find((row) => row.orderId !== null && row.orderNumber !== null)
    const link: CustomLink = {
      token: named.token,
      customerName: named.customerName,
      state: linkStateOf(sorted.map((row) => row.status)),
      createdDay: dayOfInstant(new Date(first)),
      options: sorted.map((row) => ({
        number: row.optionNumber,
        variant: row.variant,
        finish: row.finish,
        priceCents: centsOf(row.priceCents),
        state: rowState(row.status),
      })),
      order: ordered ? { id: ordered.orderId!, number: ordered.orderNumber! } : null,
    }
    return { link, newest }
  })
  return links.sort((a, b) => b.newest - a.newest).map(({ link }) => link)
}

const SHELF_TITLES: Record<string, string> = { standard: 'Custom shelf', corner: 'Custom corner shelf', console: 'Custom console' }
const INVOICE = 'materials'

/** An option in a few words: "Custom console, Walnut"; an invoice is "Invoice". */
export function optionTitle(variant: string, finish: string): string {
  if (variant === INVOICE) return 'Invoice'
  const title = SHELF_TITLES[variant] ?? 'Custom design'
  return finish.trim() === '' ? title : `${title}, ${finish.trim()}`
}

/** Labs' orders page, on the origin LABS_URL names; null with none, or one that is not an http address. */
export function labsOrdersAddress(origin: string | undefined): string | null {
  const safe = safeHttpUrl(origin ?? '')
  return safe ? new URL('/orders', safe).href : null
}

/** A paid link's rows as the action reads them: what an order is made from, render included (an invoice's lines). */
export type LinkPaidRow = {
  token: string
  optionNumber: number
  status: string
  customerName: string
  customerEmail: string | null
  priceCents: unknown
  currency: string
  shippingCents: unknown
  variant: string
  finish: string
  render: unknown
  shopifyOrderName: string | null
  paidAt: Date | null
}

export type NewOrderLine = { title: string; collection: string; quantity: number; unitCents: number; fromStock: boolean }

/** The order a paid link becomes (source custom_link, its token on it), paid in the same transaction. */
export type NewOrder = {
  shareToken: string
  customerName: string
  customerEmail: string
  shippingCents: number
  paidDay: Day
  paidVia: 'shopify' | 'other'
  lines: NewOrderLine[]
}

// An invoice's lines as labs stores them in `render` (labs' MaterialsDesign), held to what an order's line takes
const invoiceLines = z.object({
  items: z
    .array(
      z.object({
        description: z.string().trim().min(1).max(500),
        quantity: z.number().int().min(1).max(999),
        unitCents: z.number().int().min(0),
      }),
    )
    .min(1),
})

const anEmail = z.email().max(320)

/** The order's lines from one paid option: a shelf is one line at its price; an invoice is its own lines. */
function linesOf(row: LinkPaidRow, priceCents: number): NewOrderLine[] | { problem: string } {
  if (row.variant === INVOICE) {
    const parsed = invoiceLines.safeParse(row.render)
    if (!parsed.success) return { problem: 'This invoice\'s lines cannot be read.' }
    const lines = parsed.data.items.map((item) => ({ title: item.description, collection: '', quantity: item.quantity, unitCents: item.unitCents, fromStock: true }))
    const sum = lines.reduce((total, line) => total + line.quantity * line.unitCents, 0)
    return sum === priceCents ? lines : { problem: 'This invoice\'s lines do not add up to its price.' }
  }
  if (!(row.variant in SHELF_TITLES)) return { problem: 'This link holds a design admin cannot read.' }
  return [{ title: optionTitle(row.variant, row.finish), collection: 'Warped', quantity: 1, unitCents: priceCents, fromStock: false }]
}

/**
 * The order a paid link becomes, made from its paid row(s) only (an open or revoked option beside it is left
 * out), or why it cannot be made. As the stage's Decisions say: paid on labs' paid day (`paid_at`, in the
 * studio's time; a paid row without one is a problem, never today), paid via shopify when labs recorded a
 * Shopify order and other when it was marked paid by hand; a shelf is one line ("Custom console, Walnut") at
 * the link's price, to be built; an invoice is its own lines, from stock (materials are bought, not built);
 * shipping as on the row, 0 when labs left it to Shopify (null). Tax is 0: labs keeps none (Shopify worked it
 * out). Money in any shape but whole cents from zero is a problem, not a guess.
 */
export function orderFromLink(rows: readonly LinkPaidRow[]): NewOrder | { problem: string } {
  const paid = rows.filter((row) => row.status === 'paid').sort((a, b) => a.optionNumber - b.optionNumber)
  if (paid.length === 0) return { problem: 'This link is not paid.' }
  const lines: NewOrderLine[] = []
  let shippingCents = 0
  let paidDay: Day | null = null
  for (const row of paid) {
    if (row.paidAt === null) return { problem: 'Labs has no paid day for this link.' }
    if (row.currency !== 'USD') return { problem: 'This link is not in US dollars.' }
    const price = centsOf(row.priceCents)
    if (price === null) return { problem: 'This link\'s price cannot be read.' }
    const shipping = row.shippingCents === null ? 0 : centsOf(row.shippingCents)
    if (shipping === null) return { problem: 'This link\'s shipping cannot be read.' }
    const made = linesOf(row, price)
    if ('problem' in made) return made
    lines.push(...made)
    shippingCents += shipping
    const day = dayOfInstant(row.paidAt)
    if (paidDay === null || compareDays(day, paidDay) > 0) paidDay = day
  }
  const total = shippingCents + lines.reduce((sum, line) => sum + line.quantity * line.unitCents, 0)
  if (total > MAX_ORDER_CENTS) return { problem: TOO_MUCH }
  const customerName = paid[0].customerName.trim()
  if (customerName === '') return { problem: 'This link has no customer name.' }
  if (customerName.length > 200) return { problem: 'The customer\'s name is too long for an order.' }
  const email = (paid[0].customerEmail ?? '').trim()
  return {
    shareToken: paid[0].token,
    customerName,
    customerEmail: anEmail.safeParse(email).success ? email : '',
    shippingCents,
    paidDay: paidDay!,
    paidVia: paid.every((row) => row.shopifyOrderName !== null && row.shopifyOrderName !== '') ? 'shopify' : 'other',
    lines,
  }
}
