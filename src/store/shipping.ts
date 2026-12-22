import { z } from 'zod'
import { shippingPart, type TaxSettings } from '@/payments/elementsSession'
import { refusesAddress } from '@/payments/refusal'
import { SessionNotOpen, type CheckoutPayments, type ElementsSession, type UpdatedSession } from '@/payments/stripe'
import { bearerMatches } from './auth'
import { CHECKOUT_ID, publicOption, type ShipAddress, type ShipTo } from './checkout'
import {
  RETRY, TOO_MANY, UNAUTHORIZED, customerAddress, endCheckout, named, quoteFor, replaceSession, requestFor, shipRuleOf, storedOffersOf, tryChange, why,
  type Answer, type CheckoutDeps, type ShipRule, type Turns, type storeLimits,
} from './checkoutCore'
import type { CheckoutRow } from './checkoutRows'
import { holdsLines } from './linesHash'
import { planLink } from './link'

// POST /api/store/checkout/<checkoutId>/shipping: an address in, delivery offers out, written to the checkout's
// Stripe session together. The answer, branch by branch; pure of the server, as start.ts.
//
// The rule this call exists to keep (seen on the sandbox): a session that has an address and NO shipping option
// can be paid, with no shipping charged. So the address and the offers go to Stripe in ONE update, and when
// nothing can be offered, nothing is written: a session that never had an address is left alone (it cannot be
// confirmed), and one that had an address is expired and replaced, so the old address cannot be paid on.

/** The 50 states and the District of Columbia, by their two letters. */
export const US_STATES = new Set([
  'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'DC', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA', 'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO',
  'MT', 'NE', 'NV', 'NH', 'NJ', 'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT', 'VA', 'WA', 'WV', 'WI', 'WY',
])

const ZIP = /^(\d{5})(?:-?(\d{4}))?$/
/** A phone as typed: digits and the usual marks, with at least 7 digits. */
const PHONE = /^[0-9+()\-. ]{7,30}$/

/** Control characters (a newline, a tab) and the zero-width ones: not part of any address. */
const UNSEEN = /[\p{Cc}\u200B-\u200D\u2060\uFEFF]/u

/** A required field: the text with its spaces collapsed and trimmed, or null when it is missing, blank, not text, too long, or holds a control or zero-width character. */
const text = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string' || UNSEEN.test(value)) return null
  const tidy = value.replace(/\s+/g, ' ').trim()
  return tidy.length >= 1 && tidy.length <= max ? tidy : null
}
/** An optional field: undefined when it is absent, null or blank; null when it is given and wrong. */
const optional = (value: unknown, max: number): string | null | undefined => (value === undefined || value === null || (typeof value === 'string' && value.trim() === '') ? undefined : text(value, max))

/**
 * The address check: a name, line 1, a city, a two-letter US state and a 5 or 9 digit ZIP (the country `US`,
 * which may be left out). The address as stored and sent (the state in capitals, a 9 digit ZIP as 12345-6789),
 * or the names of the fields that are missing or wrong, as the request names them.
 */
export function checkAddress(body: unknown): { ok: true; shipTo: ShipTo } | { ok: false; fields: string[] } {
  const input = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>
  const from = (typeof input.address === 'object' && input.address !== null ? input.address : {}) as Record<string, unknown>

  const name = text(input.name, 200)
  const typedPhone = optional(input.phone, 30)
  const phone = typedPhone == null ? typedPhone : PHONE.test(typedPhone) && (typedPhone.match(/\d/g)?.length ?? 0) >= 7 ? typedPhone : null
  const line1 = text(from.line1, 200)
  const line2 = optional(from.line2, 200)
  const city = text(from.city, 100)
  const typedState = typeof from.state === 'string' ? from.state.trim().toUpperCase() : ''
  const state = US_STATES.has(typedState) ? typedState : null
  const zip = typeof from.postal_code === 'string' ? ZIP.exec(from.postal_code.trim()) : null
  const postalCode = zip ? (zip[2] ? `${zip[1]}-${zip[2]}` : zip[1]) : null
  const country = from.country === undefined || from.country === 'US'

  if (name === null || phone === null || line1 === null || line2 === null || city === null || state === null || postalCode === null || !country) {
    const wrong: [string, boolean][] = [['name', name === null], ['phone', phone === null], ['line1', line1 === null], ['line2', line2 === null], ['city', city === null], ['state', state === null], ['postal_code', postalCode === null], ['country', !country]]
    return { ok: false, fields: wrong.filter(([, bad]) => bad).map(([field]) => field) }
  }
  const address: ShipAddress = { line1, ...(line2 ? { line2 } : {}), city, state, postal_code: postalCode, country: 'US' }
  return { ok: true, shipTo: { name, ...(phone ? { phone } : {}), address } }
}

const checkoutIdOf = z.string().regex(CHECKOUT_ID)

export type ShippingInput = {
  authorization: string | null
  callerIp: string
  clientIp: string | null
  /** The `<checkoutId>` of the path, as it came. */
  checkoutId: string
  body?: unknown
  /** Reads the body: called only after the secret matched and the limits allowed. Wins over `body`. */
  readBody?: () => Promise<unknown>
}

const problem = (status: number, name: string, more: Record<string, unknown> = {}): Answer => ({ status, body: { problem: name, ...more } })
const EXPIRED = problem(409, 'expired')
const CLOSED = problem(409, 'closed')
const PICKUP = problem(409, 'pickup')

/** One instance's limits and turns, shared with the start call's (the route makes one of each for both). */
export function createShippingHandler(limits: ReturnType<typeof storeLimits>, inTurn: Turns) {
  async function quoted(id: string, shipTo: ShipTo, settings: TaxSettings, deps: CheckoutDeps & { payments: CheckoutPayments }, now: Date): Promise<Answer> {
    let row: CheckoutRow | null
    try {
      row = await deps.rows.read(id)
    } catch (error) {
      deps.log(`Store checkout ${named(id)}: the checkout could not be read: ${why(error)}`)
      return RETRY
    }
    if (row === null) return EXPIRED
    if (row.status === 'completed') return CLOSED
    const { sessionId, orderId, statusToken } = row
    if (row.status !== 'open' || row.expiresAt.getTime() <= now.getTime() || sessionId === null || orderId === null || statusToken === null) return EXPIRED
    if (row.delivery === 'pickup') return PICKUP
    const stripe = deps.payments

    // A custom link's checkout is priced by the link's own rule, read as the link is NOW: a link that is not as this checkout was made
    // (re-priced, revoked, shipping changed) is not priced for: the page starts again through the start call, which makes a new checkout.
    let rule: ShipRule | null = null
    if (row.kind === 'link') {
      if (row.shareToken === null || row.shareOption === null) return EXPIRED
      try {
        const plan = planLink(await deps.links.rows(row.shareToken), row.shareOption)
        // Paid (labs says so, or an order already holds the link's token): nothing more is priced for it
        if (plan.kind === 'closed' || (await deps.links.orderOf(row.shareToken)) !== null) {
          await endCheckout({ id, sessionId, marker: row.marker }, deps)
          return CLOSED
        }
        // Not as this checkout was made: its session, which may hold an address and offers, is not left payable
        if (plan.kind !== 'ok' || plan.offer.fingerprint !== row.shareFingerprint) {
          await endCheckout({ id, sessionId, marker: row.marker }, deps)
          return EXPIRED
        }
        rule = await shipRuleOf(plan.offer, deps.links)
      } catch (error) {
        deps.log(`Store checkout ${named(id)}: the link could not be read: ${why(error)}`)
        return RETRY
      }
    }
    const drafts = await quoteFor(deps.rates, rule, row.lines, shipTo.address, (error) => deps.log(`Store checkout ${named(id)}: the rates could not be read: ${why(error)}`), deps.rateBudgetMs)
    // The carrier could not say (busy, slow, not reached): nothing is known of this address. Nothing is written and
    // no session is ended: the one the customer's card form holds still stands, with the address and offers it had
    // (the page does not let it be paid while the address typed is not the one priced), and the page asks again.
    // Answering `no_rates` here ended that session under the customer and told them the address could not be priced.
    if (drafts === 'unknown') return RETRY
    if (drafts === 'no_rates') {
      // Never had an address: the session is left alone (it cannot be confirmed), and nothing is stored
      if (row.shipTo === null) return { status: 200, body: { options: [], problem: 'no_rates' } }
      // Had one: that session could still be paid to the old address, so it goes, and the address with it
      const replaced = await replaceSession({ ...row, sessionId, orderId, statusToken }, { lines: row.lines, subtotalCents: row.subtotalCents, delivery: row.delivery }, settings, deps, now)
      // Paid meanwhile: this call's `closed` carries no token (the start call's does)
      if (!replaced.ok) return replaced.answer.status === 409 ? CLOSED : replaced.answer
      return { status: 200, body: { options: [], problem: 'no_rates', clientSecret: replaced.clientSecret } }
    }

    // The session as it is built now: a session made under another tax switch (or any other part that cannot be
    // updated in place) never gets options shaped for the setting it was not made with. The start call replaces it.
    let session: ElementsSession
    let wanted: string | undefined
    try {
      session = await stripe.readSession(sessionId)
      wanted = requestFor({ kind: row.kind, id, orderId, statusToken, delivery: row.delivery, lines: row.lines, expiresAt: row.expiresAt }, settings, deps).metadata.request_fingerprint
    } catch (error) {
      deps.log(`Store checkout ${named(id)}: the session could not be checked: ${why(error)}`)
      return RETRY
    }
    if (session.status === 'complete') return CLOSED
    if (session.status !== 'open') {
      await tryChange(deps.rows, id, row.marker, { status: 'expired' }, deps.log, 'the checkout could not be ended')
      return EXPIRED
    }
    if (session.fingerprint === null || session.fingerprint !== wanted) return EXPIRED
    // Its lines are not the row's (a line update Stripe applied and never answered): nothing is written, the page
    // starts again through the start call, which writes the row's lines back
    // (by the subtotal and by the lines' hash: two carts of one price differ only in the hash)
    if (session.subtotalCents !== row.subtotalCents || !holdsLines(session.linesHash, row.lines)) return EXPIRED

    // The row first: its marker moves, so of two calls for one checkout only one goes on to Stripe. And it says
    // "an address is in flight, its offers unknown" (offers null): if Stripe applies the update and the answer is
    // never recorded, the row still says there may be an address on the session, so a later `no_rates` replaces
    // the session and the start call's check against the session repairs it.
    const claimed = await tryChange(deps.rows, id, row.marker, { shipTo, offers: null }, deps.log, 'the checkout could not be saved')
    if (claimed === null) return RETRY
    // then Stripe: the address and the offers, in one update, never the address alone
    let updated: UpdatedSession
    try {
      updated = await stripe.updateSession(sessionId, shippingPart({ name: shipTo.name, address: shipTo.address }, drafts, settings))
    } catch (error) {
      if (refusesAddress(error)) {
        // Stripe took the request and refused the address itself (nothing was applied): the row names what the
        // session still holds, and the customer is told the address is the problem, not asked to retry for ever
        await tryChange(deps.rows, id, claimed, { shipTo: row.shipTo, offers: row.offers }, deps.log, 'the checkout could not be put back')
        return problem(422, 'address', { fields: ['address'] })
      }
      if (error instanceof SessionNotOpen) {
        if (error.status === 'complete') {
          // Paid before this update: the address that was paid on is the old one, so the row says that again
          await tryChange(deps.rows, id, claimed, { shipTo: row.shipTo, offers: row.offers }, deps.log, 'the checkout could not be put back')
          return CLOSED
        }
        // Its session is over: the row is ended (best effort), so the next start call begins a new checkout
        await tryChange(deps.rows, id, claimed, { status: 'expired' }, deps.log, 'the checkout could not be ended')
        return EXPIRED
      }
      deps.log(`Store checkout ${named(id)}: Stripe did not update session ${named(sessionId)}: ${why(error)}`)
      return RETRY
    }
    // then Stripe's answer stored: the address, the offers with Stripe's rate ids, and Stripe's own totals
    const offers = storedOffersOf(drafts, updated)
    if (offers === null) {
      deps.log(`Store checkout ${named(id)}: Stripe's answer does not match the offers sent`)
      return RETRY
    }
    const kept = await tryChange(deps.rows, id, claimed, { shipTo, offers, contact: { name: shipTo.name, phone: shipTo.phone } }, deps.log, 'the offers could not be saved')
    if (kept === null) return RETRY
    return { status: 200, body: { options: offers.options.map(publicOption), selectedId: offers.selectedId, totals: offers.totals } }
  }

  return async function handle(input: ShippingInput, deps: CheckoutDeps): Promise<Answer> {
    const now = deps.now()
    if (!bearerMatches(input.authorization, deps.secret)) return limits.wrongSecret(input.callerIp, now.getTime()) ? UNAUTHORIZED : TOO_MANY
    // Not an id of ours: no such checkout, with nothing looked up
    const id = checkoutIdOf.safeParse(input.checkoutId)
    if (!id.success) return EXPIRED
    if (!limits.shipping(id.data, customerAddress(input.clientIp, input.callerIp), now.getTime())) return TOO_MANY

    const checked = checkAddress(input.readBody ? await input.readBody() : input.body)
    if (!checked.ok) return problem(422, 'address', { fields: checked.fields })

    const { payments } = deps
    if (payments === null) {
      deps.log('Store checkout: Stripe is not connected (the secret key)')
      return RETRY
    }
    let settings: TaxSettings
    try {
      settings = await deps.settings()
    } catch {
      deps.log('Store checkout: could not read the settings')
      return RETRY
    }
    return inTurn(id.data, () => quoted(id.data, checked.shipTo, settings, { ...deps, payments }, now))
  }
}
