import { z } from 'zod'
import { MIN_CHARGE_CENTS } from '@/payments/payment'
import { linesPart, shippingPart, type ElementsSessionRequest, type ElementsUpdate, type ShippingPart, type TaxSettings } from '@/payments/elementsSession'
import { refusesAddress } from '@/payments/refusal'
import { LinesHashNotKept, SessionNotOpen, type CheckoutPayments, type ElementsSession, type UpdatedSession } from '@/payments/stripe'
import type { OfferDraft } from '@/shipping/rates'
import { bearerMatches } from './auth'
import { CHECKOUT_ID, publicOption, type AnswerLine, type Delivery, type ShippingMode, type ShipTo, type StoredOffers } from './checkout'
import {
  NOT_FOUND, RETRY, TOO_MANY, UNAUTHORIZED, closedAnswer, customerAddress, endOpenOfLink, expiryFrom, letGo, named, quoteFor, replaceSession, requestFor, shipRuleOf, storedOffersOf, tryChange, why,
  type Answer, type CheckoutDeps, type ShipRule, type Turns, type storeLimits,
} from './checkoutCore'
import type { CheckoutRow } from './checkoutRows'
import { MAX_CART_LINES, freezeCart, frozenLineCents, withinOrderLimit, type Frozen, type FrozenLine } from './freeze'
import { holdsLines, linesHash } from './linesHash'
import { planLink, type LinkOffer, type LinkRow, type LinkShipping } from './link'
import { createOrderStart, namesOrder } from './payOrder'

// POST /api/store/checkout, the start call: price a cart, freeze its lines in a `checkouts` row, and make (or
// reuse, or update) its one Stripe session. The answer, branch by branch; the route hands in the request's parts
// and the dependencies, so a test needs no server, database or Stripe.
//
// - No `checkoutId`, or one that is unknown, expired, of another kind, or whose session is gone: a new checkout.
//   Nothing of the row that was named is said.
// - An open one whose session is open and built as one is built now (its fingerprint): the same checkout.
//   Unchanged lines: nothing is asked of Stripe that changes anything. Changed lines: the session's line_items
//   are updated in place with their hash (linesHash.ts: the session's metadata says which lines it holds), and
//   when an address is stored the offers are quoted again and sent with it in the SAME update. A changed delivery (or any other part that cannot be updated in place): the session is expired and
//   one of the other shape is made on the same row, so the client secret differs from the last answer.
// - Paid (the row completed, or Stripe says the session is complete): 409 `closed`, with the status token
//   because the caller named that very checkout.
// The order of every change is the row (compare-and-set on its marker), then Stripe, then Stripe's answer stored.

const INVALID: Answer = { status: 422, body: { problem: 'invalid' } }
const EMPTY: Answer = { status: 422, body: { problem: 'empty' } }

/** A value typed into a contact field: trimmed, and nothing when empty. */
const typed = (max: number) => z.string().trim().max(max).transform((value) => (value === '' ? undefined : value)).nullish()
/** Loose on purpose: something, an at sign, something with a dot. Stripe takes the email itself, on the page. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

const cartLine = z.object({
  variantId: z.string().min(1).max(255),
  // Whole numbers only; one outside 1 to 99 is clamped by the freezer, not refused
  quantity: z.number().int().min(-1_000_000).max(1_000_000),
  // What the site showed, to say "the price changed": never used as a price
  unitCents: z.number().int().min(0).max(999_999_999).nullish(),
})

const startBody = z.object({
  checkoutId: z.string().max(255).nullish(),
  source: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('cart'), lines: z.array(cartLine).max(MAX_CART_LINES) }),
    z.object({ kind: z.literal('link'), token: z.string().min(1).max(64), option: z.number().int().min(0).max(1_000) }),
  ]),
  delivery: z.enum(['ship', 'pickup']),
  contact: z.object({ name: typed(200), email: typed(320).refine((value) => value == null || EMAIL.test(value)), phone: typed(40) }).nullish(),
})

/** A custom link's start: the link's token (a bearer: never logged), the option's number, and what the option asks as the link is now. */
type LinkStart = { token: string; option: number; offer: LinkOffer }

type Start = { checkoutId: string | null; lines: { variantId: string; quantity: number; unitCents?: number }[]; delivery: Delivery; contact: { name?: string; email?: string; phone?: string }; link?: LinkStart }

export type StartInput = {
  authorization: string | null
  /** The address the request itself came from (the website's server). */
  callerIp: string
  /** `X-Store-Client-IP`, as sent: trusted only once the secret matched, and only for the rate limit. */
  clientIp: string | null
  /** The body parsed as JSON, or anything else when it could not be read. */
  body?: unknown
  /** Reads the body: called only after the secret matched and the limit allowed, so a caller without the secret never has its body buffered. Wins over `body`. */
  readBody?: () => Promise<unknown>
}

type Ready = CheckoutDeps & { payments: CheckoutPayments; publishableKey: string }

/** How a checkout's shipping is priced, as the answer says it: a cart's delivery by carrier, a pickup with none, a link's own `fixed` (with its amount), `free` or `calculated`. */
function shippingAnswer(delivery: Delivery, link: LinkShipping | undefined): { mode: ShippingMode; amountCents?: number } {
  if (link === undefined) return { mode: delivery === 'pickup' ? 'pickup' : 'calculated' }
  return link.mode === 'fixed' ? { mode: 'fixed', amountCents: link.amountCents } : { mode: link.mode }
}

const answerLines = (lines: readonly FrozenLine[]): AnswerLine[] =>
  lines.map((line) => ({ variantId: line.variantId, title: line.title, variantTitle: line.variantTitle, quantity: line.quantity, unitCents: line.unitCents, lineCents: frozenLineCents(line), imageSrc: line.imageSrc }))

/**
 * The row's own name and phone, for a page that was reloaded: a delivery's name comes back in `shipTo`, a pickup has
 * none. What this call writes wins over what the row held (a write sets only the fields it names). Never the email:
 * the page keeps its own copy, and an answer that named one would hand it to whoever holds the checkout's id.
 */
type AnswerContact = { name: string | null; phone: string | null }
const answerContact = (held: { name?: string | null; phone?: string | null }, written: Start['contact'] = {}): AnswerContact =>
  ({ name: written.name ?? held.name ?? null, phone: written.phone ?? held.phone ?? null })

type View = {
  id: string
  statusToken: string
  clientSecret: string
  publishableKey: string
  expiresAt: Date
  delivery: Delivery
  frozen: Frozen
  shipTo: ShipTo | null
  /** The name and phone the row holds once this call's write is in. Never the email. */
  contact: AnswerContact
  offers: StoredOffers | null
  selectedId: string | null
  /** A link's shipping; absent for a cart. */
  link?: LinkShipping
}

/** The 200: every field of the design's answer, and the publishable key. The client secret is in this body and nowhere else. */
function started(view: View): Answer {
  return {
    status: 200,
    body: {
      checkoutId: view.id,
      statusToken: view.statusToken,
      clientSecret: view.clientSecret,
      publishableKey: view.publishableKey,
      expiresAt: view.expiresAt.toISOString(),
      delivery: view.delivery,
      lines: answerLines(view.frozen.lines),
      subtotalCents: view.frozen.subtotalCents,
      changes: view.frozen.changes,
      shipping: shippingAnswer(view.delivery, view.link),
      shipTo: view.shipTo,
      contact: view.contact,
      options: view.offers?.options.map(publicOption) ?? [],
      selectedId: view.selectedId,
    },
  }
}

/**
 * Whether a session written with one cart holds the other too: the same things, names, prices and quantities, in
 * order (the lines' hash, which the session carries: a cart that differs here is sent to Stripe, lines and hash together).
 */
function sameAtStripe(a: readonly FrozenLine[], b: readonly FrozenLine[]): boolean {
  return linesHash(a) === linesHash(b)
}

/** Whether the row would hold the same lines: every field of every line. */
function sameLines(a: readonly FrozenLine[], b: readonly FrozenLine[]): boolean {
  const flat = (line: FrozenLine) => JSON.stringify([line.variantId, line.productId, line.title, line.variantTitle, line.collection, line.quantity, line.unitCents, line.fromStock, line.imageSrc, line.officeTitle ?? null])
  return a.length === b.length && a.every((line, at) => flat(line) === flat(b[at]))
}

/**
 * Whether a session still holds what its row says (the row is the truth: Stripe can apply a change whose answer
 * we never saw, and the row is then put back or never written). `same`: it does. `resend`: its lines, address or
 * offers differ, so they are written again (lines, and with an address on the row the offers quoted again, in one
 * update). `replace`: it holds an address or offers the row has none of, which cannot be taken off a session, so
 * it is expired and a new one made. A pickup's one $0 option is not an address.
 *
 * The lines agree when the subtotal does AND the session's hash of its lines is the row's (linesHash): two carts of
 * one price (the same piece in another finish) differ only there. A session with no hash (made before the hash
 * was written) is judged by its subtotal alone, never as a mismatch.
 */
export function sessionVerdict(row: CheckoutRow, session: ElementsSession): 'same' | 'resend' | 'replace' {
  const linesAgree = session.subtotalCents === row.subtotalCents && holdsLines(session.linesHash, row.lines)
  if (row.shipTo === null) {
    const holdsAddress = session.hasShipTo || (row.delivery === 'ship' && session.rateIds.length > 0)
    if (holdsAddress) return 'replace'
    return linesAgree ? 'same' : 'resend'
  }
  const ids = row.offers?.options.map((offer) => offer.id) ?? null
  const offersAgree = ids !== null && ids.length === session.rateIds.length && ids.every((id, at) => id === session.rateIds[at])
  return linesAgree && session.hasShipTo && offersAgree ? 'same' : 'resend'
}

/** The contact fields the request names that the row does not already hold as given. */
function contactChange(row: CheckoutRow, contact: Start['contact']): Start['contact'] | undefined {
  const change: Start['contact'] = {}
  if (contact.name !== undefined && contact.name !== row.contact.name) change.name = contact.name
  if (contact.email !== undefined && contact.email !== row.contact.email) change.email = contact.email
  if (contact.phone !== undefined && contact.phone !== row.contact.phone) change.phone = contact.phone
  return Object.keys(change).length > 0 ? change : undefined
}

/** One instance's limits and turns. The route makes one of each for both calls; a test makes its own. */
export function createStartHandler(limits: ReturnType<typeof storeLimits>, inTurn: Turns) {
  /** The cart priced from the catalog as it is now, or the answer that ends the call: nothing to buy, or not an amount that can be charged. */
  async function priced(start: Start, deps: Ready): Promise<Frozen | Answer> {
    // A link's option is frozen as the link says it is now (the start call read it, and checked it can be charged)
    if (start.link) return { lines: start.link.offer.lines.map((line) => ({ ...line })), subtotalCents: start.link.offer.subtotalCents, changes: [] }
    let frozen: Frozen
    try {
      frozen = freezeCart(start.lines, await deps.catalog(start.lines.map((line) => line.variantId)), deps.photos)
    } catch {
      // Never the error's message: a query's parameters can sit in it
      deps.log('Store checkout: could not read the catalog')
      return RETRY
    }
    if (frozen.lines.length === 0) return EMPTY
    // Under Stripe's least charge, or past what an order can hold: not a cart that can be paid for
    if (frozen.subtotalCents < MIN_CHARGE_CENTS || !withinOrderLimit(frozen)) return INVALID
    return frozen
  }

  /**
   * A new checkout: the row (no session yet), then the session, then its id on the row. For a link, every other open
   * checkout of that link is ended first (another option, another browser, the one this replaces), and `movedFrom`
   * is the price the replaced checkout held, so the answer can say the price moved.
   */
  async function fresh(start: Start, settings: TaxSettings, deps: Ready, now: Date, movedFrom?: number): Promise<Answer> {
    const frozen = await priced(start, deps)
    if ('status' in frozen) return frozen
    if (start.link) {
      const ended = await endOpenOfLink(start.link.token, start.checkoutId, deps)
      if (ended !== null) return ended
      if (movedFrom !== undefined && movedFrom !== frozen.subtotalCents) frozen.changes.push({ variantId: null, reason: 'price' })
    }
    const minted = deps.mint()
    const expiresAt = expiryFrom(now)
    let request: ElementsSessionRequest
    try {
      request = requestFor({ kind: start.link ? 'link' : 'cart', id: minted.checkoutId, orderId: minted.orderId, statusToken: minted.statusToken, delivery: start.delivery, lines: frozen.lines, expiresAt }, settings, deps)
    } catch (error) {
      deps.log(`Store checkout ${named(minted.checkoutId)}: no session request could be built: ${why(error)}`)
      return RETRY
    }

    // What the request gives wins; the link's customer fills the rest (a checkout this call makes only: a reuse never writes the link's name over what the customer typed)
    const contact: Start['contact'] = start.link ? { ...(start.link.offer.customerName ? { name: start.link.offer.customerName } : {}), ...(start.link.offer.customerEmail ? { email: start.link.offer.customerEmail } : {}), ...start.contact } : start.contact
    let marker: string
    try {
      marker = await deps.rows.insert({
        id: minted.checkoutId, orderId: minted.orderId, projectId: minted.projectId, statusToken: minted.statusToken, lines: frozen.lines, subtotalCents: frozen.subtotalCents, delivery: start.delivery,
        contact,
        expiresAt, ...(start.link ? { link: { token: start.link.token, option: start.link.option, fingerprint: start.link.offer.fingerprint } } : {}),
      })
    } catch (error) {
      deps.log(`Store checkout ${named(minted.checkoutId)}: the checkout could not be saved: ${why(error)}`)
      return RETRY
    }
    let made: { id: string; clientSecret: string }
    try {
      made = await deps.payments.createSession(request)
    } catch (error) {
      deps.log(`Store checkout ${named(minted.checkoutId)}: no Stripe session was made: ${why(error)}`)
      await tryChange(deps.rows, minted.checkoutId, marker, { status: 'expired' }, deps.log, 'the checkout could not be ended')
      return RETRY
    }
    if ((await tryChange(deps.rows, minted.checkoutId, marker, { sessionId: made.id }, deps.log, 'the session could not be kept')) === null) {
      await letGo(deps.payments, made.id, minted.checkoutId, deps.log)
      return RETRY
    }
    return started({ id: minted.checkoutId, statusToken: minted.statusToken, clientSecret: made.clientSecret, publishableKey: deps.publishableKey, expiresAt, delivery: start.delivery, frozen, shipTo: null, contact: answerContact(contact), offers: null, selectedId: null, link: start.link?.offer.shipping })
  }

  /** The checkout the request names, if it is still one: reused, updated in place, or given a new session. Otherwise a new checkout. */
  async function resume(id: string, start: Start, settings: TaxSettings, deps: Ready, now: Date): Promise<Answer> {
    let row: CheckoutRow | null
    try {
      row = await deps.rows.read(id)
    } catch (error) {
      deps.log(`Store checkout ${named(id)}: the checkout could not be read: ${why(error)}`)
      return RETRY
    }
    // Unknown, or not this kind's (a cart's start never touches a link's row, nor a link's a cart's), or another link's, or another option's: a new
    // checkout, and nothing of that row is said (another option of this link is ended by the new checkout, as the one open checkout of the link)
    const mine = start.link === undefined ? row?.kind === 'cart' : row?.kind === 'link' && row.shareToken === start.link.token && row.shareOption === start.link.option
    if (row === null || !mine) return fresh(start, settings, deps, now)
    if (row.status === 'completed') return closedAnswer(row.statusToken)
    const { sessionId, orderId, statusToken } = row
    // This link and option's own earlier checkout, ended or not: what it was priced at is what the customer saw, so a new price is said
    // (the shipping call ends a checkout whose link moved, and the page starts again with the same id). A row of another link, option, kind, or none: nothing is learned.
    const was = start.link ? row.subtotalCents : undefined
    if (row.status !== 'open' || sessionId === null || orderId === null || statusToken === null) return fresh(start, settings, deps, now, was)

    let session: ElementsSession
    try {
      session = await deps.payments.readSession(sessionId)
    } catch (error) {
      deps.log(`Store checkout ${named(id)}: Stripe did not answer for session ${named(sessionId)}: ${why(error)}`)
      return RETRY
    }
    // Stripe says paid while the row is still open (the webhook has not landed yet): closed too
    if (session.status === 'complete') return closedAnswer(statusToken)
    if (session.status !== 'open' || session.clientSecret === null || row.expiresAt.getTime() <= now.getTime()) {
      // Its session is over, or its 4 hours are: the row is ended (best effort) and a new checkout begins
      await tryChange(deps.rows, id, row.marker, { status: 'expired' }, deps.log, 'the checkout could not be ended')
      return fresh(start, settings, deps, now, was)
    }
    // The link is not as this checkout was made (re-priced, another finish, a shipping change, revoked): it is not reused. A new checkout
    // is made from the link as it is now, which ends this one and its session first.
    if (start.link && row.shareFingerprint !== start.link.offer.fingerprint) return fresh(start, settings, deps, now, row.subtotalCents)
    const open = { ...row, sessionId, orderId, statusToken }

    const frozen = await priced(start, deps)
    if ('status' in frozen) {
      // `retry` changes nothing and leaves the row open; `empty` and `invalid` mean no cart that can be paid for
      if (frozen !== EMPTY && frozen !== INVALID) return frozen
      // The customer emptied the cart (or it can no longer be charged): a payable session for lines they removed is not left open. Expired first,
      // then the row ended; if Stripe cannot be asked the row stays open, so the next call tries again.
      let closed: 'expired' | 'complete' | 'gone'
      try {
        closed = await deps.payments.expireSession(sessionId)
      } catch (error) {
        deps.log(`Store checkout ${named(id)}: Stripe did not close session ${named(sessionId)}: ${why(error)}`)
        return RETRY
      }
      if (closed === 'complete') return closedAnswer(statusToken)
      await tryChange(deps.rows, id, row.marker, { status: 'expired' }, deps.log, 'the checkout could not be ended')
      return frozen
    }
    let wanted: ElementsSessionRequest
    try {
      wanted = requestFor({ kind: row.kind, id, orderId, statusToken, delivery: start.delivery, lines: frozen.lines, expiresAt: row.expiresAt }, settings, deps)
    } catch (error) {
      deps.log(`Store checkout ${named(id)}: no session request could be built: ${why(error)}`)
      return RETRY
    }
    const contact = contactChange(row, start.contact)
    const view = { id, statusToken, publishableKey: deps.publishableKey, delivery: start.delivery, frozen, contact: answerContact(row.contact, contact), link: start.link?.offer.shipping }

    // What cannot be updated in place differs (the delivery shape above all), or the session holds an address the
    // row does not have: a new session on the same row
    const verdict = sessionVerdict(row, session)
    if (session.fingerprint === null || session.fingerprint !== wanted.metadata.request_fingerprint || verdict === 'replace') {
      const replaced = await replaceSession(open, { lines: frozen.lines, subtotalCents: frozen.subtotalCents, delivery: start.delivery, contact }, settings, deps, now)
      if (!replaced.ok) return replaced.answer
      return started({ ...view, clientSecret: replaced.clientSecret, expiresAt: replaced.expiresAt, shipTo: null, offers: null, selectedId: null })
    }

    // The same lines at Stripe, and the session holds what the row says: nothing is asked of Stripe. The row takes
    // what only it holds (a photo, a contact).
    if (verdict === 'same' && sameAtStripe(row.lines, frozen.lines)) {
      if (contact !== undefined || !sameLines(row.lines, frozen.lines)) {
        const kept = await tryChange(deps.rows, id, row.marker, { lines: frozen.lines, subtotalCents: frozen.subtotalCents, contact }, deps.log, 'the checkout could not be saved')
        if (kept === null) return RETRY
      }
      // The option chosen now, when it is one of the stored offers (the customer may have picked another since)
      const chosen = row.offers?.options.some((offer) => offer.id === session.selectedRateId) ? session.selectedRateId : (row.offers?.selectedId ?? null)
      return started({ ...view, clientSecret: session.clientSecret, expiresAt: row.expiresAt, shipTo: row.shipTo, offers: row.offers, selectedId: chosen })
    }

    // Changed lines, or a session that differs from its row. With an address stored the offers are quoted again, for the new lines, and go in the same update.
    let drafts: OfferDraft[] | null = null
    let part: ShippingPart | null = null
    if (row.shipTo !== null) {
      let rule: ShipRule | null = null
      try {
        rule = start.link ? await shipRuleOf(start.link.offer, deps.links) : null
      } catch (error) {
        deps.log(`Store checkout ${named(id)}: the link's shipping could not be read: ${why(error)}`)
        return RETRY
      }
      const quote = await quoteFor(deps.rates, rule, frozen.lines, row.shipTo.address, (error) => deps.log(`Store checkout ${named(id)}: the rates could not be read: ${why(error)}`), deps.rateBudgetMs)
      if (quote === 'no_rates' || quote === 'unknown') {
        // The new cart cannot be priced to the stored address: no payment may be possible on a session holding
        // it, so that session goes and the address with it. The same when the carrier could not say (`unknown`):
        // "try again" here would have the page put the customer's edit back, so the new lines go on a new session
        // and the page posts the address again through the shipping call, which answers "try again" for a busy carrier
        const replaced = await replaceSession(open, { lines: frozen.lines, subtotalCents: frozen.subtotalCents, delivery: start.delivery, contact }, settings, deps, now)
        if (!replaced.ok) return replaced.answer
        return started({ ...view, clientSecret: replaced.clientSecret, expiresAt: replaced.expiresAt, shipTo: null, offers: null, selectedId: null })
      }
      drafts = quote
      part = shippingPart({ name: row.shipTo.name, address: row.shipTo.address }, quote, settings)
    }
    // The lines and their hash, together: the session then says which lines it holds
    const lines = linesPart(frozen.lines, start.delivery, settings)
    const update: ElementsUpdate = part === null ? lines : { ...lines, ...part }

    // The row first
    const claimed = await tryChange(deps.rows, id, row.marker, { lines: frozen.lines, subtotalCents: frozen.subtotalCents, contact }, deps.log, 'the checkout could not be saved')
    if (claimed === null) return RETRY
    // then Stripe
    let updated: UpdatedSession
    try {
      updated = await deps.payments.updateSession(sessionId, update)
    } catch (error) {
      // Stripe refuses the stored address itself (a resend of an address it can no longer take): that address can
      // never be written again, so the session is replaced and the address cleared, and the customer types it
      // again. Never a retry that repeats until the row expires.
      if (part !== null && refusesAddress(error)) {
        const replaced = await replaceSession({ ...open, marker: claimed }, { lines: frozen.lines, subtotalCents: frozen.subtotalCents, delivery: start.delivery, contact }, settings, deps, now)
        if (!replaced.ok) return replaced.answer
        return started({ ...view, clientSecret: replaced.clientSecret, expiresAt: replaced.expiresAt, shipTo: null, offers: null, selectedId: null })
      }
      // Stripe took the call and its answer does not carry the hash sent (LinesHashNotKept): the session may hold
      // the new lines under the old hash, so it is never kept, and never handed back. It is replaced by a new one
      // (its hash is written when it is made), as for a refused address. The row passed holds the NEW lines, so a
      // replacement that fails leaves a row that disagrees with the session's hash, and the next call repairs it.
      if (error instanceof LinesHashNotKept) {
        deps.log(`Store checkout ${named(id)}: Stripe updated session ${named(sessionId)} without the lines' hash. The session is replaced.`)
        const held = { ...open, marker: claimed, lines: frozen.lines, subtotalCents: frozen.subtotalCents }
        const replaced = await replaceSession(held, { lines: frozen.lines, subtotalCents: frozen.subtotalCents, delivery: start.delivery, contact }, settings, deps, now)
        if (!replaced.ok) return replaced.answer
        return started({ ...view, clientSecret: replaced.clientSecret, expiresAt: replaced.expiresAt, shipTo: null, offers: null, selectedId: null })
      }
      // Stripe did not take the change: the row is put back to the lines the session holds, so the two agree and
      // the site's next try sends the change again. (Paid meanwhile: the order is then made from what was paid for.)
      const back = await tryChange(deps.rows, id, claimed, { lines: row.lines, subtotalCents: row.subtotalCents }, deps.log, 'the checkout could not be put back')
      const paid = error instanceof SessionNotOpen && error.status === 'complete'
      if (back === null) deps.log(`Store checkout ${named(id)}: its lines could not be put back after Stripe refused them${paid ? ', and it is paid' : ''}`)
      if (paid) return closedAnswer(statusToken)
      deps.log(`Store checkout ${named(id)}: Stripe did not update session ${named(sessionId)}: ${why(error)}`)
      return RETRY
    }
    // then Stripe's answer stored
    let offers = row.offers
    if (drafts !== null) {
      offers = storedOffersOf(drafts, updated)
      if (offers === null) deps.log(`Store checkout ${named(id)}: Stripe's answer does not match the offers sent`)
      if (offers === null || (await tryChange(deps.rows, id, claimed, { offers }, deps.log, 'the offers could not be saved')) === null) return RETRY
    }
    return started({ ...view, clientSecret: session.clientSecret, expiresAt: row.expiresAt, shipTo: row.shipTo, offers, selectedId: offers?.selectedId ?? null })
  }

  /**
   * The link as it is now, or the answer that ends the call. Unknown, revoked, not payable and no such option are
   * one answer (404 `not_found`); a link already paid is `closed` (409), with the status token only when the caller
   * named the very checkout that was paid (a caller holding only the link's token gets none). A refused link also
   * ends its open checkouts: a revoked link is not left payable on a session made before.
   */
  async function linkStart(token: string, option: number, start: Start, deps: Ready): Promise<LinkStart | Answer> {
    let plan: ReturnType<typeof planLink>
    let rows: LinkRow[]
    let order: Awaited<ReturnType<Ready['links']['orderOf']>>
    try {
      rows = await deps.links.rows(token)
      plan = planLink(rows, option)
      order = await deps.links.orderOf(token)
    } catch (error) {
      // Never the error's message: a query's parameters carry the token
      deps.log(`Store checkout: a link could not be read: ${why(error)}`)
      return RETRY
    }
    // An order that holds the link's token has paid it, whatever labs has marked yet
    if (plan.kind === 'closed' || order !== null) {
      // Labs marked it paid by hand, or an order made by hand holds it (no checkout): its open checkouts and their sessions are ended before it is said
      const ended = await endOpenOfLink(token, start.checkoutId, deps)
      if (ended !== null) return ended
      return closedAnswer(order !== null && order.checkoutId !== null && order.checkoutId === start.checkoutId ? order.statusToken : null)
    }
    if (plan.kind === 'not_found') {
      if (plan.reason === 'too_many_lines' && deps.office) {
        try {
          await deps.office(`This invoice has too many lines to pay on the website. Link …${token.slice(-6)}.`)
        } catch (error) {
          deps.log(`Store checkout: the office could not be told of a link: ${why(error)}`)
        }
      }
      // A refusal ends what it makes unpayable and nothing else: a revoked option ends that option's checkouts, a link with nothing
      // live ends them all, and an option that does not exist on a live link ends nothing (the customer's other checkout stays)
      const live = rows.some((row) => row.status === 'open' && row.revokedAt === null)
      const exists = rows.some((row) => row.optionNumber === option)
      const ended = !live ? await endOpenOfLink(token, start.checkoutId, deps) : exists ? await endOpenOfLink(token, start.checkoutId, deps, option) : null
      return ended ?? NOT_FOUND
    }
    return { token, option, offer: plan.offer }
  }

  /** What follows the shape of the checkout being known: the pickup's tax location, then the run. */
  async function finish(start: Start, settings: TaxSettings, deps: Ready, run: () => Promise<Answer>): Promise<Answer> {
    // A pickup is taxed at the studio's tax location, as /pay needs it: with the tax switch on and none set it is
    // refused. With the switch off the session carries no tax details at all.
    if (start.delivery === 'pickup' && settings.tax && settings.pickupLocation === null) {
      deps.log('Store checkout: STRIPE_TAX_PICKUP_LOCATION is not set, so a pickup cannot be started')
      return RETRY
    }
    return run()
  }

  const orderStart = createOrderStart(limits, inTurn)

  return async function handle(input: StartInput, deps: CheckoutDeps): Promise<Answer> {
    const now = deps.now()
    if (!bearerMatches(input.authorization, deps.secret)) return limits.wrongSecret(input.callerIp, now.getTime()) ? UNAUTHORIZED : TOO_MANY
    if (!limits.start(customerAddress(input.clientIp, input.callerIp), now.getTime())) return TOO_MANY

    const body = input.readBody ? await input.readBody() : input.body
    // An office order's pay link (`source: { kind: 'order', token }`): the order's own session, with no checkout row (payOrder.ts)
    if (namesOrder(body)) return orderStart(body, deps, now)
    const parsed = startBody.safeParse(body)
    if (!parsed.success) return INVALID
    const { contact, source } = parsed.data
    // A link's start calls are counted per link too: a link's page must not be a way to make this server call Stripe without bound
    if (source.kind === 'link' && !limits.link(source.token, now.getTime())) return TOO_MANY
    const start: Start = {
      checkoutId: parsed.data.checkoutId != null && CHECKOUT_ID.test(parsed.data.checkoutId) ? parsed.data.checkoutId : null,
      lines: source.kind === 'cart' ? source.lines.map((line) => ({ variantId: line.variantId, quantity: line.quantity, ...(line.unitCents == null ? {} : { unitCents: line.unitCents }) })) : [],
      delivery: parsed.data.delivery,
      contact: { ...(contact?.name ? { name: contact.name } : {}), ...(contact?.email ? { email: contact.email } : {}), ...(contact?.phone ? { phone: contact.phone } : {}) },
    }

    if (deps.siteUrl === null) {
      deps.log('Store checkout: STORE_SITE_URL is not set, so no session can be made')
      return RETRY
    }
    const { payments, publishableKey } = deps
    if (payments === null || publishableKey === null) {
      deps.log('Store checkout: Stripe is not connected (the secret key or the publishable key)')
      return RETRY
    }
    let settings: TaxSettings
    try {
      settings = await deps.settings()
    } catch {
      deps.log('Store checkout: could not read the settings')
      return RETRY
    }
    const ready: Ready = { ...deps, payments, publishableKey }

    const cartRun = (): Promise<Answer> => {
      const id = start.checkoutId
      return id === null ? fresh(start, settings, ready, now) : inTurn(id, () => resume(id, start, settings, ready, now))
    }
    if (source.kind !== 'link') return finish(start, settings, ready, cartRun)

    // A link's calls take one turn at a time per link, and the link is read INSIDE it: a start that waited acts on the link as it is when its
    // turn comes (a second browser must not slip a second open checkout in beside the first, nor start on a link paid while it waited)
    return inTurn(`link:${source.token}`, async () => {
      const found = await linkStart(source.token, source.option, start, ready)
      if ('status' in found) return found
      start.link = found
      // The link decides the shape of the checkout: a shelf ships (its customer does not choose Pick up), an invoice with no delivery is a pickup
      if (start.delivery === 'pickup' && found.offer.delivery !== 'pickup') return INVALID
      start.delivery = found.offer.delivery
      return finish(start, settings, ready, cartRun)
    })
  }
}
