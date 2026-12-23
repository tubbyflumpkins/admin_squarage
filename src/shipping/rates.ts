// Where a checkout's delivery offers come from, and the order they are offered in. Pure: no carrier, no Stripe,
// no database. A rate source prices the frozen lines to an address; the shipping call (src/store/shipping.ts)
// orders what it answers and writes it to Stripe with the address, in one update. Task A3 writes the real source
// (carrier rates, freight, local delivery); until then the only one is the test flat rate (testFlatRate.ts).

/** What an offer is: the studio's own delivery, a carrier's service, freight, or a custom link's fixed or free shipping. */
export const OFFER_KINDS = ['local_delivery', 'carrier', 'freight', 'fixed', 'free'] as const
export type OfferKind = (typeof OFFER_KINDS)[number]

/**
 * An offer before Stripe has given it an id: what it is, the words the customer reads, its price, and how long it takes
 * (business days). A carrier offer also names its carrier and service (`carrier`, `serviceToken`), for a later label
 * purchase, and says the handling the studio added to the carrier's price (`handlingCents`, in `amountCents`
 * already; 0 is "none"), which decides the charge's tax code (`deliveryTaxCode`, src/payments/session.ts). All three
 * are stored with the checkout and never leave the server (`publicOption`, src/store/checkout.ts).
 */
export type OfferDraft = { kind: OfferKind; label: string; amountCents: number; minDays?: number; maxDays?: number; carrier?: string; serviceToken?: string; handlingCents?: number }

/** An offer as the checkout answers it: `id` is Stripe's shipping rate id from the update that set it, good until the next update. */
export type Offer = OfferDraft & { id: string }

/** The address offers are priced to: what the shipping call checked (a US address). */
export type RateAddress = { line1: string; line2?: string; city: string; state: string; postal_code: string; country: 'US' }

/** What a rate source reads of a line: enough to find how the variant ships, and how many. */
export type RateLine = { variantId: string | null; productId: string | null; quantity: number; unitCents: number }

/** `no_rates`: nothing can be offered to this address (it cannot be priced, or the carrier failed). Never an error for the customer's address. */
export type Quote = OfferDraft[] | 'no_rates'

/** How much of the call's time budget is left, in milliseconds, read when asked. Given by the caller that holds the budget. */
export type RateBudget = { leftMs(): number }

/**
 * Thrown by a source that could not find out: its carrier was not reached, was slow, or said it is asked too often.
 * Nothing is known of the address, and asking again may answer. The caller answers "try again" (never `no_rates`,
 * which says this address cannot be priced and ends the session that held the last one).
 */
export class RatesUnknown extends Error {
  constructor() {
    super('The carrier could not say.')
    this.name = 'RatesUnknown'
  }
}

/**
 * Prices a checkout's lines to an address. May throw: the caller takes a throw as `no_rates`, but RatesUnknown as
 * "not known, ask again". `signal` aborts when
 * the call's time budget (RATE_BUDGET_MS) is spent: a source should stop then; one that does not is given up on anyway.
 * `budget` says how much of that time is left, for a source that may ask its carrier a second time.
 */
export interface RateSource {
  quote(lines: readonly RateLine[], address: RateAddress, signal?: AbortSignal, budget?: RateBudget): Promise<Quote>
}

/** How long the shipping call waits for a rate source: the page's own update gives up after 20 seconds, and the checkout's turn is held meanwhile. */
export const RATE_BUDGET_MS = 8_000

/** A carrier is asked a second time only while at least this much of the budget is left (ruled 2026-12-21). */
export const SECOND_TRY_NEEDS_MS = 4_000

/**
 * How long a carrier that said it is busy is left alone before the second try (priceShipping's askCarrier). Asked
 * again at once it says the same (seen 2026-12-22, every time). Short enough to fit: a first answer of two seconds,
 * this, and the four seconds a second try needs are inside the call's eight.
 */
export const BUSY_WAIT_MS = 1_500

/** Stripe takes at most five shipping options on a session. */
export const MAX_OFFERS = 5

/**
 * The offers in the order they are offered: local delivery first when there is one (Stripe selects the first, so
 * it is the default), then the rest by price, cheapest first, ties in the order the source gave them. At most
 * MAX_OFFERS: the cheapest are kept.
 */
export function orderOffers(drafts: readonly OfferDraft[]): OfferDraft[] {
  const numbered = drafts.map((draft, at) => ({ draft, at }))
  const rank = (kind: OfferKind) => (kind === 'local_delivery' ? 0 : 1)
  numbered.sort((a, b) => rank(a.draft.kind) - rank(b.draft.kind) || a.draft.amountCents - b.draft.amountCents || a.at - b.at)
  return numbered.slice(0, MAX_OFFERS).map(({ draft }) => draft)
}

/** Whether a draft is one Stripe can take: a label, a whole amount of cents from 0, whole days when given; its handling, when it says one, whole cents from 0. */
export function validDraft(draft: OfferDraft): boolean {
  const days = (value: number | undefined) => value === undefined || (Number.isInteger(value) && value >= 1 && value <= 365)
  return (
    OFFER_KINDS.includes(draft.kind) &&
    draft.label.trim() !== '' &&
    draft.label.length <= 100 &&
    Number.isInteger(draft.amountCents) &&
    draft.amountCents >= 0 &&
    draft.amountCents <= 99_999_999 &&
    days(draft.minDays) &&
    days(draft.maxDays) &&
    (draft.handlingCents === undefined || (Number.isInteger(draft.handlingCents) && draft.handlingCents >= 0)) &&
    (draft.minDays === undefined || draft.maxDays === undefined || draft.minDays <= draft.maxDays)
  )
}
