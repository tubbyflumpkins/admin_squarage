import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { ShippingPart } from '@/payments/elementsSession'
import type { OrderSessionRequest } from '@/payments/orderSession'
import type { PayRead } from '@/payments/queries'
import { SessionNotOpen, type OrderPayments, type StoredSession, type UpdatedSession } from '@/payments/stripe'
import type { PayOrder } from '@/payments/view'
import { stripeFailure } from './checkoutFakes'
import type { PayOrderStore } from './payOrder'

// Stand-ins for the unit tests of an office order paid on the website's page (payOrder.test.ts, start.test.ts's
// fakeDeps). Tests only: nothing under src/app imports this. The order keeps the real rules of the two statements
// the calls send (storeSession, sessionStill: read from the statement itself, so a changed statement fails here),
// and the Stripe keeps sessions and records every call. Every token, id and secret here is invented.

export const PAY = 'unitInventedPayTokenAA'
export const STATUS = 'unitInventedStatusTokenAAAAAAAAA'
export const ORDER_ID = 'a0000000-0000-4000-8000-000000000001'
export const TYPED_EMAIL = 'office-typed@example.test'

export const payOrder: PayOrder = {
  id: ORDER_ID,
  number: 102,
  customerEmail: TYPED_EMAIL,
  delivery: 'shipping',
  shippingCents: 12_500,
  taxCents: 4_180,
  paidDay: null,
  paidVia: null,
  cancelled: false,
  paymentPendingAt: null,
  stripePaidCents: null,
  refundedCents: null,
  discountCents: 0,
  items: [
    { title: 'Tiled side table', quantity: 2, unitCents: 45_000 },
    { title: 'Custom shelf', quantity: 1, unitCents: 120_000 },
  ],
}

export type OrderStripeCall =
  | { op: 'create'; id: string; request: OrderSessionRequest }
  | { op: 'read'; id: string }
  | { op: 'expire'; id: string }
  | { op: 'update'; id: string; update: ShippingPart }

type Held = { status: 'open' | 'complete' | 'expired'; uiMode: 'elements' | 'embedded_page'; clientSecret: string; request: OrderSessionRequest; expiresAt: number; address: ShippingPart['collected_information'] | null; rates: { id: string; amountCents: number }[] }

/** Stripe for an office order's session: it keeps what it is sent and answers an update with its own sums. */
export function fakeOrderStripe() {
  const sessions = new Map<string, Held>()
  const calls: OrderStripeCall[] = []
  let made = 0
  let rates = 0
  const state = {
    sessions,
    calls,
    /** Fails the next call of this kind once, as Stripe not answering. */
    failNext: null as 'create' | 'read' | 'update' | 'expire' | null,
    /** Refuses an update's address, as Stripe refusing the address itself. */
    refuseAddress: false,
    /** Answers an update with this much more on the delivery charge than was sent: a Stripe that is wrong. */
    addToShipping: 0,
    /** Tax as a share of goods and delivery, on a session Stripe works the tax out for. */
    taxRate: 0.1,
    /**
     * A Stripe that makes a session that is not what was asked: `unselected` leaves the one option off the total,
     * `amount` charges the option 100 too little, `subtotal` charges the lines 100 too much, `discount` takes 100
     * off, `total` answers a total that is not its parts, `none` answers with no totals at all.
     */
    madeWrong: null as 'unselected' | 'amount' | 'subtotal' | 'discount' | 'total' | 'none' | null,
    open: () => [...sessions].filter(([, session]) => session.status === 'open').map(([id]) => id),
    of: <Op extends OrderStripeCall['op']>(op: Op) => calls.filter((call): call is Extract<OrderStripeCall, { op: Op }> => call.op === op),
    /** A session the pay page made for the order: embedded, so this page can never mount it. */
    seedEmbedded(id: string, request: OrderSessionRequest) {
      sessions.set(id, { status: 'open', uiMode: 'embedded_page', clientSecret: `${id}_secret_embedded`, request, expiresAt: request.expires_at, address: null, rates: [] })
    },
  }
  const failing = (kind: 'create' | 'read' | 'update' | 'expire') => {
    if (state.failNext !== kind) return
    state.failNext = null
    throw stripeFailure()
  }
  const payments: OrderPayments = {
    async createSession(request) {
      failing('create')
      const id = `cs_test_order${++made}`
      calls.push({ op: 'create', id, request })
      const first = request.shipping_options?.[0]
      sessions.set(id, {
        status: 'open', uiMode: 'elements', clientSecret: `${id}_secret_order${made}`, request, expiresAt: request.expires_at, address: null,
        rates: first ? [{ id: `shr_order${++rates}`, amountCents: first.shipping_rate_data.fixed_amount.amount }] : [],
      })
      // What the session charges as made: the lines, and the one option sent with it (a pickup's), selected
      const held = sessions.get(id)!
      const wrong = state.madeWrong
      const subtotalCents = request.line_items.reduce((sum, line) => sum + line.price_data.unit_amount * line.quantity, 0) + (wrong === 'subtotal' ? 100 : 0)
      const shippingCents = wrong === 'unselected' ? 0 : (held.rates[0]?.amountCents ?? 0) - (wrong === 'amount' ? 100 : 0)
      const discountCents = wrong === 'discount' ? 100 : 0
      const taxCents = request.automatic_tax ? Math.round((subtotalCents + shippingCents) * state.taxRate) : 0
      const totalCents = subtotalCents - discountCents + shippingCents + taxCents + (wrong === 'total' ? -shippingCents - 1 : 0)
      const amounts: UpdatedSession | null = wrong === 'none' ? null : { subtotalCents, discountCents, shippingCents, taxCents, totalCents, rates: held.rates, selectedRateId: wrong === 'unselected' ? null : (held.rates[0]?.id ?? null) }
      return { id, clientSecret: `${id}_secret_order${made}`, amounts }
    },
    async readSession(id): Promise<StoredSession> {
      calls.push({ op: 'read', id })
      failing('read')
      const session = sessions.get(id)
      if (!session) return { status: 'gone', clientSecret: null, returnUrl: null, automaticTax: false, expiresAt: null, fingerprint: null }
      return {
        status: session.status,
        clientSecret: session.uiMode === 'elements' ? session.clientSecret : null,
        returnUrl: session.request.return_url,
        automaticTax: session.request.automatic_tax?.enabled === true,
        expiresAt: session.expiresAt,
        fingerprint: session.request.metadata.request_fingerprint ?? null,
      }
    },
    async updateSession(id, update): Promise<UpdatedSession> {
      calls.push({ op: 'update', id, update })
      failing('update')
      const session = sessions.get(id)
      if (!session) throw new SessionNotOpen('gone')
      if (session.status !== 'open') throw new SessionNotOpen(session.status)
      if (state.refuseAddress) throw Object.assign(new Error('Stripe refused the address.'), { type: 'StripeInvalidRequestError', param: 'collected_information[shipping_details][address]' })
      session.address = update.collected_information
      session.rates = update.shipping_options.map((option) => ({ id: `shr_order${++rates}`, amountCents: option.shipping_rate_data.fixed_amount.amount }))
      const subtotalCents = session.request.line_items.reduce((sum, line) => sum + line.price_data.unit_amount * line.quantity, 0)
      const shippingCents = session.rates[0].amountCents + state.addToShipping
      const taxCents = session.request.automatic_tax ? Math.round((subtotalCents + shippingCents) * state.taxRate) : 0
      return { subtotalCents, discountCents: 0, shippingCents, taxCents, totalCents: subtotalCents + shippingCents + taxCents, rates: session.rates, selectedRateId: session.rates[0].id }
    },
    async expireSession(id) {
      calls.push({ op: 'expire', id })
      failing('expire')
      const session = sessions.get(id)
      if (!session) return 'gone'
      if (session.status === 'complete') return 'complete'
      session.status = 'expired'
      return 'expired'
    },
  }
  return Object.assign(state, { payments })
}

/**
 * One order behind its pay token, with the two statements' own rules. `storeSession` (an update) takes only while
 * the token and the marker are as read and the order holds the session read or none; `sessionStill` (a select)
 * only while all three are exactly as read. Anything else sent here is a statement these calls must not send.
 */
export function fakeOrders(stripe: ReturnType<typeof fakeOrderStripe>, seed: { order?: Partial<PayOrder>; statusToken?: string | null; sessionId?: string | null } = {}) {
  const held = { token: PAY as string | null, marker: 'marker-1', sessionId: seed.sessionId ?? null, statusToken: seed.statusToken === undefined ? STATUS : seed.statusToken, order: { ...payOrder, ...seed.order } as PayOrder }
  let tick = 1
  const state = {
    held,
    reads: 0,
    statements: [] as { kind: 'store' | 'still'; took: boolean }[],
    /** Fails the next read or statement once, as a database that did not answer. */
    failNext: null as 'read' | 'store' | null,
    /** Runs once, after the next read: another writer getting in between the read and the write. */
    afterRead: null as (() => void) | null,
    /** The office changes the order: its fields move and so does its marker (every such write does). */
    change(over: Partial<PayOrder>) {
      held.order = { ...held.order, ...over }
      held.marker = `marker-${++tick}`
    },
  }
  const failing = (kind: 'read' | 'store') => {
    if (state.failNext !== kind) return
    state.failNext = null
    // A driver's error text carries the query's parameters: the calls must never log it
    throw Object.assign(new Error(`select … from orders where pay_token = ${PAY}`), { name: 'NeonDbError' })
  }
  const store: PayOrderStore = {
    payments: stripe.payments,
    async read(token): Promise<PayRead | null> {
      state.reads += 1
      failing('read')
      const found = held.token === token ? { order: structuredClone(held.order), marker: held.marker, sessionId: held.sessionId, statusToken: held.statusToken } : null
      const then = state.afterRead
      state.afterRead = null
      then?.()
      return found
    },
    async store(statement: SQL): Promise<unknown[]> {
      failing('store')
      const query = new PgDialect().sqlToQuery(statement)
      const text = query.sql.replace(/\s+/g, ' ').trim()
      if (text.startsWith('update orders o set stripe_session_id = $1')) {
        const [sessionId, orderId, token, marker, read] = query.params as [string, string, string, string, string | null]
        const took = orderId === held.order.id && token === held.token && marker === held.marker && (held.sessionId === null || held.sessionId === read)
        if (took) held.sessionId = sessionId
        state.statements.push({ kind: 'store', took })
        return took ? [{ id: orderId }] : []
      }
      if (text.startsWith('select o.id from orders o')) {
        const [orderId, token, marker, read] = query.params as [string, string, string, string]
        const took = orderId === held.order.id && token === held.token && marker === held.marker && held.sessionId === read
        state.statements.push({ kind: 'still', took })
        return took ? [{ id: orderId }] : []
      }
      throw new Error('The fake order: a statement these calls do not send.')
    },
  }
  return Object.assign(state, { store })
}
