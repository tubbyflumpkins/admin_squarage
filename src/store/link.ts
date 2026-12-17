import { createHash } from 'node:crypto'
import { z } from 'zod'
import { canonical } from '@/lib/canonical'
import { MAX_ORDER_CENTS } from '@/orders/money'
import { centsOf, optionTitle } from '@/payments/links'
import { MIN_CHARGE_CENTS } from '@/payments/payment'
import type { Delivery } from './checkout'
import { MAX_CART_LINES, MAX_UNIT_CENTS, type FrozenLine } from './freeze'

// A labs custom link as the website checkout reads it (`shared_designs`, labs' table: read here, never written).
// Pure: no database. A link is the rows that share a token, one per option; the checkout's `option` is the row's
// `option_number`, the number labs permanently gives an option and writes on `orders.share_option`.
//
// What a link can ask of the checkout:
// - a shelf option is ONE line at the option's price; an invoice is its own lines (its price is their sum);
// - its shipping is `calculated` (the "Ships like" variant's boxes), `fixed` (the row's amount), `free` (0), or,
//   for an invoice whose delivery is `none`, a `pickup`: the pickup shape, no address.
// Whatever the link cannot be paid as (revoked, not in dollars, a price or lines that cannot be read, an amount
// Stripe cannot charge) is refused as an unknown link is: `not_found`, so a guesser learns nothing.

/** One row of `shared_designs` as the checkout reads it. Money and times arrive as the driver gives them; this file reads them. */
export type LinkRow = {
  token: string
  optionNumber: number
  status: string
  customerName: string
  customerEmail: string | null
  priceCents: unknown
  currency: string
  shippingCents: unknown
  shippingWeightLb: unknown
  shipsLike: string | null
  shipsLikeVariantId: string | null
  variant: string
  finish: string
  /** `design.name` of a shelf; null when it has none (an invoice's `design` has a title, not a name). */
  designName: string | null
  /** The resolved render params (a shelf) or the invoice's lines again. */
  render: unknown
  /** `revoked_at` as an instant (any shape the driver gives), or null. */
  revokedAt: Date | string | null
}

/** How the link's option is shipped. */
export type LinkShipping =
  | { mode: 'calculated'; shipsLikeVariantId: string | null }
  | { mode: 'fixed'; amountCents: number }
  | { mode: 'free' }
  | { mode: 'pickup' }

/** What an open, payable option asks of the checkout. */
export type LinkOffer = {
  /** What the checkout's row remembers: any change of it later means the link is no longer as it was priced. */
  fingerprint: string
  customerName: string
  /** The link's customer's email when it is one an order may hold, else ''. */
  customerEmail: string
  lines: FrozenLine[]
  subtotalCents: number
  shipping: LinkShipping
  /** The shape of the checkout: `ship`, or `pickup` for an invoice with no delivery. */
  delivery: Delivery
  /** The design's own name, or the variant's words (an invoice: "Invoice"). `shipping_weight_lb` is in the fingerprint only: it prices nothing. */
  title: string
}

/** The link's answer to the start call: payable as `offer`, already paid, or refused (unknown, revoked, not payable, no such option). */
export type LinkPlan = { kind: 'ok'; offer: LinkOffer } | { kind: 'closed' } | { kind: 'not_found'; reason?: 'too_many_lines' }

const MATERIALS = 'materials'
const SHELF_VARIANTS = ['standard', 'corner', 'console'] as const
const WORDS: Record<string, string> = { standard: 'Standard', corner: 'Corner', console: 'Console' }
// What the link page calls the piece and its type (the website's SHARED_PRODUCT_NAMES and SHARED_VARIANT_LABELS, lib/sharedDesign.ts): the customer reads these
const PRODUCT_NAMES: Record<string, string> = { standard: 'Warped Shelf', corner: 'Warped Corner Shelf', console: 'Warped Console' }
const TYPE_LABELS: Record<string, string> = { standard: 'Standard', corner: 'Corner Unit', console: 'Console' }

const invoice = z.object({
  items: z.array(z.object({ description: z.string().trim().min(1).max(500), quantity: z.number().int().min(1).max(999), unitCents: z.number().int().min(0).max(MAX_UNIT_CENTS) })).min(1),
  delivery: z.enum(['none', 'fixed']),
})

const instantText = (value: Date | string | null): string | null => {
  if (value === null) return null
  const at = value instanceof Date ? value : new Date(value)
  return Number.isNaN(at.getTime()) ? String(value) : at.toISOString()
}

/** The text a stored jsonb comes back as, parsed; what is not JSON stays text (so the fingerprint still sees it). */
const jsonOf = (value: unknown): unknown => {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

/**
 * What the link was when the checkout was made, as one hash: exactly the fields the design lists (price,
 * currency, shipping amount and weight, ships like and its variant, the variant, the finish, the render, the
 * status and `revoked_at`). SHA-256, hex, of their canonical JSON. A reuse or a payment that finds another hash
 * finds a link changed since.
 */
export function linkFingerprint(row: LinkRow): string {
  const content = {
    price_cents: row.priceCents === null || row.priceCents === undefined ? null : String(row.priceCents),
    currency: row.currency,
    shipping_cents: row.shippingCents === null || row.shippingCents === undefined ? null : String(row.shippingCents),
    shipping_weight_lb: row.shippingWeightLb === null || row.shippingWeightLb === undefined ? null : String(row.shippingWeightLb),
    ships_like: row.shipsLike,
    ships_like_variant_id: row.shipsLikeVariantId,
    variant: row.variant,
    finish: row.finish,
    render: jsonOf(row.render),
    status: row.status,
    revoked_at: instantText(row.revokedAt),
  }
  return createHash('sha256').update(JSON.stringify(canonical(content))).digest('hex')
}

/** The link's option as the checkout would freeze it, or the reason it cannot be: never the row's own values in a message. */
/** `several`: the link has more than one option, so the customer's line says which. */
function offerOf(row: LinkRow, several: boolean): LinkOffer | 'too_many_lines' | null {
  if (row.currency.trim().toLowerCase() !== 'usd') return null
  const price = centsOf(row.priceCents)
  if (price === null || price < MIN_CHARGE_CENTS || price > MAX_ORDER_CENTS) return null
  const shippingCents = row.shippingCents === null || row.shippingCents === undefined ? null : centsOf(row.shippingCents)
  // A shipping amount that is there but cannot be read is not guessed at
  if (shippingCents === null && row.shippingCents !== null && row.shippingCents !== undefined) return null

  let lines: FrozenLine[]
  let shipping: LinkShipping
  let delivery: Delivery = 'ship'
  let title: string
  const fixedOrFree = (cents: number): LinkShipping => (cents === 0 ? { mode: 'free' } : { mode: 'fixed', amountCents: cents })

  if (row.variant === MATERIALS) {
    const parsed = invoice.safeParse(jsonOf(row.render))
    if (!parsed.success) return null
    // The website reads at most MAX_CART_LINES lines: more cannot be paid there, and is never cut
    if (parsed.data.items.length > MAX_CART_LINES) return 'too_many_lines'
    lines = parsed.data.items.map((item) => ({
      variantId: null, productId: null, title: item.description, variantTitle: '', collection: '', quantity: item.quantity, unitCents: item.unitCents, fromStock: true, imageSrc: null,
    }))
    // The lines must add up to the price the link says, as addLinkToOrders requires
    if (lines.reduce((sum, line) => sum + line.quantity * line.unitCents, 0) !== price) return null
    if (parsed.data.delivery === 'none') {
      shipping = { mode: 'pickup' }
      delivery = 'pickup'
    } else {
      if (shippingCents === null) return null
      shipping = fixedOrFree(shippingCents)
    }
    title = 'Invoice'
  } else {
    if (!(SHELF_VARIANTS as readonly string[]).includes(row.variant)) return null
    const name = (row.designName ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
    title = name === '' ? optionTitle(row.variant, '').trim() : name
    // The customer reads the product ("Warped Shelf") and the option as the link page words it; the design's own name (the studio names it
    // after the customer) is only the office's: the order's line, its build task and its project keep it, as the by-hand path's do
    const finish = row.finish.trim()
    lines = [{
      variantId: null, productId: null, title: PRODUCT_NAMES[row.variant], variantTitle: `${several ? `Option ${row.optionNumber} / ` : ''}${TYPE_LABELS[row.variant]} / ${finish}`, collection: 'Warped', quantity: 1, unitCents: price, fromStock: false, imageSrc: null,
      officeTitle: `${title}, ${WORDS[row.variant]} / ${finish}`,
    }]
    shipping = shippingCents === null ? { mode: 'calculated', shipsLikeVariantId: row.shipsLikeVariantId } : fixedOrFree(shippingCents)
  }
  if (shipping.mode === 'fixed' && price + shipping.amountCents > MAX_ORDER_CENTS) return null
  const email = (row.customerEmail ?? '').trim()
  return {
    fingerprint: linkFingerprint(row),
    customerName: row.customerName.replace(/\s+/g, ' ').trim().slice(0, 200),
    customerEmail: email.length <= 320 && z.email().safeParse(email).success ? email : '',
    lines,
    subtotalCents: price,
    shipping,
    delivery,
    title,
  }
}

/**
 * What the start call may do with option `option` of the link made of `rows`: pay it (`ok`), show that it is paid
 * (`closed`: any row paid, labs marks the others closed then), or refuse it (`not_found`: no such link, no such
 * option, an option that is not open, a revoked one, or one that cannot be paid as it stands).
 */
export function planLink(rows: readonly LinkRow[], option: number): LinkPlan {
  if (rows.some((row) => row.status === 'paid')) return { kind: 'closed' }
  const row = rows.find((one) => one.optionNumber === option)
  if (!row || row.status !== 'open' || row.revokedAt !== null) return { kind: 'not_found' }
  const offer = offerOf(row, rows.filter((one) => one.status === 'open' && one.revokedAt === null).length > 1)
  if (offer === 'too_many_lines') return { kind: 'not_found', reason: 'too_many_lines' }
  return offer === null ? { kind: 'not_found' } : { kind: 'ok', offer }
}

/**
 * Whether a paid checkout's link is as it was when the checkout was made: the option still there, still open, and
 * its fingerprint the one the checkout holds. A link gone, revoked, paid by hand or re-priced since is not.
 */
export function linkUnchanged(rows: readonly LinkRow[], option: number, fingerprint: string | null): boolean {
  const row = rows.find((one) => one.optionNumber === option)
  return fingerprint !== null && row !== undefined && row.status === 'open' && row.revokedAt === null && linkFingerprint(row) === fingerprint
}

/** The link's customer name as the fallback for an order's name (the option's row, else any row of the link), or ''. */
export function linkCustomerName(rows: readonly LinkRow[], option: number): string {
  const row = rows.find((one) => one.optionNumber === option) ?? rows[0]
  return (row?.customerName ?? '').replace(/\s+/g, ' ').trim().slice(0, 200)
}

/**
 * What the checkout asks of the database about links (the reads of linkRead.ts; the tests stand their own in). Every
 * read throws when the database cannot be asked, and a throw is never shown to a customer: the call says `retry`.
 */
export interface LinkStore {
  /** Every row of the link with this token (one per option), or none. `shared_designs` is labs' table: read only. */
  rows(token: string): Promise<LinkRow[]>
  /** The order that holds this link's token, if one does: the checkout it was made from and that order's status token (each null for one made by hand). */
  orderOf(token: string): Promise<{ checkoutId: string | null; statusToken: string | null } | null>
  /** The product a catalog variant belongs to, or null when no such variant exists (a link's "Ships like" may go stale). */
  productOf(variantId: string): Promise<string | null>
}
