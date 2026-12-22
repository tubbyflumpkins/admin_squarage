import type { Offer } from '@/shipping/rates'
import type { FrozenLine } from './freeze'

// The website checkout's own types and constants (the design's Part 2). Pure and client-safe: no database, no
// Stripe. A cart is a `checkouts` row, not an order: it mints the order's id up front, and the order is made by
// the webhook from the row's frozen lines when Stripe says paid.

/** How long a checkout lives, on its row and on its Stripe session: 4 hours. The cart outlives it in the browser. */
export const CHECKOUT_SECONDS = 4 * 60 * 60

/**
 * A checkout's status token: 32 url-safe characters (24 random bytes, base64url), 192 bits. It names the
 * checkout, and later its order, to the customer's own browser (the done page, the order page): a bearer, so it
 * is never logged and never in an error.
 */
export const STATUS_TOKEN = /^[A-Za-z0-9_-]{32}$/

/** A new status token: 24 random bytes from the platform's secure source, base64url (no padding at that length). */
export function newStatusToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** A checkout row's id, and the order and project ids it mints: uuids, as every id this app makes. */
export const CHECKOUT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export type Delivery = 'ship' | 'pickup'

/** A US address as the shipping call checked it: the state two capitals, the ZIP 5 digits or 5-4. */
export type ShipAddress = { line1: string; line2?: string; city: string; state: string; postal_code: string; country: 'US' }

/** Where a checkout ships: what `checkouts.ship_to` holds, and what a reload is shown. */
export type ShipTo = { name: string; phone?: string; address: ShipAddress }

/**
 * What Stripe answered the update that set the offers: its numbers, never our sums. `discountCents` is what a
 * discount code applied on the page takes off (0 with none; absent on offers stored before discount codes, which
 * means none): `subtotalCents` is before it and `totalCents` after it, so the total is the subtotal less the
 * discount, plus shipping and tax. Kept and answered, never compared.
 */
export type Totals = { subtotalCents: number; discountCents?: number; shippingCents: number; taxCents: number; totalCents: number }

/**
 * What `checkouts.offers` holds once an address is stored: the offers with the Stripe rate ids of the LAST
 * update (ids from an earlier one are refused by Stripe), the one Stripe selected, and that update's totals.
 */
export type StoredOffers = { options: Offer[]; selectedId: string | null; totals: Totals }

/** An option as the website is answered it: exactly these keys. The stored offer also holds `carrier` and `serviceToken` (for a label), which never leave the server. */
export type PublicOption = { id: string; kind: Offer['kind']; label: string; amountCents: number; minDays?: number; maxDays?: number }

/** The offer as the browser may see it: named key by key, so a field added to an offer later cannot leak by accident. */
export function publicOption(offer: Offer): PublicOption {
  return {
    id: offer.id,
    kind: offer.kind,
    label: offer.label,
    amountCents: offer.amountCents,
    ...(offer.minDays === undefined ? {} : { minDays: offer.minDays }),
    ...(offer.maxDays === undefined ? {} : { maxDays: offer.maxDays }),
  }
}

/** A line as the start call answers it: the frozen line, less what only the order needs, with its total. */
export type AnswerLine = Pick<FrozenLine, 'variantId' | 'title' | 'variantTitle' | 'quantity' | 'unitCents' | 'imageSrc'> & { lineCents: number }

/** How a checkout's shipping is priced: by carrier (`calculated`), a link's own `fixed` or `free`, or none for a `pickup`. */
export type ShippingMode = 'calculated' | 'fixed' | 'free' | 'pickup'
