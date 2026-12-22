import type { ElementsSessionRequest, ElementsUpdate, TaxSettings } from '@/payments/elementsSession'
import { LinesHashNotKept, SessionNotOpen, type CheckoutPayments, type ElementsSession, type FoundPromotionCode, type PromotionCodeAnswer, type PromotionCodeRequest, type PromotionCodes } from '@/payments/stripe'
import type { RateSource } from '@/shipping/rates'
import type { CheckoutDeps } from './checkoutCore'
import type { CheckoutChange, CheckoutRow, CheckoutRows, NewCheckout } from './checkoutRows'
import type { CartRows } from './freeze'
import { linesHashOf } from './linesHash'
import type { LinkRow, LinkStore } from './link'
import { fakeOrderStripe, fakeOrders } from './payOrderFakes'

// Stand-ins for the unit tests of the two checkout calls (start.test.ts, shipping.test.ts). Tests only: nothing
// under src/app imports this. The rows keep the real rule (a write takes only while the row is open and its
// marker is the one read, and every write moves the marker); the Stripe keeps sessions, gives each update new
// rate ids, and records every call, so a test can say exactly what was asked of Stripe.

export type RowCall = { op: 'read' | 'insert' | 'change'; id: string; change?: CheckoutChange; took?: boolean }

export function fakeRows(seed: CheckoutRow[] = []) {
  const held = new Map<string, CheckoutRow>(seed.map((row) => [row.id, row]))
  const calls: RowCall[] = []
  let tick = 0
  const stamp = () => `marker-${++tick}`
  const state = {
    held,
    calls,
    /** Fails the next call of this kind once, as a database that did not answer. */
    failNext: null as 'read' | 'insert' | 'change' | null,
    /** Makes a change lose, as if another writer moved the marker first: by the number of the change (1 is the next one). */
    loseChange: null as number | null,
    changes: 0,
    /** Another writer: sets fields and moves the marker, whatever the row's status. */
    touch(id: string, over: Partial<CheckoutRow>) {
      const row = held.get(id)
      if (row) held.set(id, { ...row, ...over, marker: stamp() })
    },
  }
  const failing = (kind: 'read' | 'insert' | 'change') => {
    if (state.failNext !== kind) return
    state.failNext = null
    // A driver's error text carries the query's parameters: the calls must never log it
    throw Object.assign(new Error('insert into checkouts … params: Test Customer, test@example.test, 1 Test St'), { name: 'NeonDbError' })
  }
  const rows: CheckoutRows = {
    async read(id) {
      calls.push({ op: 'read', id })
      failing('read')
      const row = held.get(id)
      return row ? structuredClone(row) : null
    },
    async openOfLink(token: string) {
      calls.push({ op: 'read', id: `link:${token.slice(-6)}` })
      failing('read')
      return [...held.values()].filter((row) => row.kind === 'link' && row.shareToken === token && row.status === 'open').map((row) => ({ id: row.id, sessionId: row.sessionId, statusToken: row.statusToken, shareOption: row.shareOption, marker: row.marker }))
    },
    async insert(row: NewCheckout) {
      calls.push({ op: 'insert', id: row.id })
      failing('insert')
      if (held.has(row.id)) throw new Error('duplicate key')
      const marker = stamp()
      held.set(row.id, {
        id: row.id, kind: row.link ? 'link' : 'cart', status: 'open', orderId: row.orderId, statusToken: row.statusToken, sessionId: null,
        shareToken: row.link?.token ?? null, shareOption: row.link?.option ?? null, shareFingerprint: row.link?.fingerprint ?? null, lines: structuredClone(row.lines), subtotalCents: row.subtotalCents,
        delivery: row.delivery, contact: { name: row.contact.name ?? null, email: row.contact.email ?? null, phone: row.contact.phone ?? null }, shipTo: null, offers: null, expiresAt: row.expiresAt, marker,
      })
      return marker
    },
    async change(id, marker, change) {
      state.changes += 1
      failing('change')
      const row = held.get(id)
      const lost = state.loseChange === state.changes
      if (lost && row) held.set(id, { ...row, marker: stamp() })
      const took = !lost && row !== undefined && row.status === 'open' && row.marker === marker
      calls.push({ op: 'change', id, change, took })
      if (!took || !row) return null
      const next: CheckoutRow = { ...row, marker: stamp() }
      if (change.lines !== undefined) next.lines = structuredClone(change.lines)
      if (change.subtotalCents !== undefined) next.subtotalCents = change.subtotalCents
      if (change.delivery !== undefined) next.delivery = change.delivery
      if (change.contact?.name) next.contact = { ...next.contact, name: change.contact.name }
      if (change.contact?.email) next.contact = { ...next.contact, email: change.contact.email }
      if (change.contact?.phone) next.contact = { ...next.contact, phone: change.contact.phone }
      if (change.shipTo !== undefined) next.shipTo = structuredClone(change.shipTo)
      if (change.offers !== undefined) next.offers = structuredClone(change.offers)
      if (change.sessionId !== undefined) next.sessionId = change.sessionId
      if (change.expiresAt !== undefined) next.expiresAt = change.expiresAt
      if (change.status !== undefined) next.status = change.status
      held.set(id, next)
      return next.marker
    },
  }
  return Object.assign(state, { rows })
}

/** A labs link's option row: a console in Walnut, $1,200, shipping calculated, ships like a catalog variant. */
export const shelfRow = (over: Partial<LinkRow> = {}): LinkRow => ({
  token: 'AbCdEfGhIjKlMnOpQrStUv', optionNumber: 1, status: 'open', customerName: 'Link Customer', customerEmail: 'link.customer@example.test', priceCents: 120_000, currency: 'USD',
  shippingCents: null, shippingWeightLb: 45, shipsLike: 'The Tall Standard', shipsLikeVariantId: 'v-ship', variant: 'console', finish: 'Walnut', designName: 'Tall Wave', render: { width: 48 }, revokedAt: null, ...over,
})

/** An invoice: 5 sheets and edge banding, $250, delivery none (the pickup shape). */
export const invoiceRow = (over: Partial<LinkRow> = {}): LinkRow =>
  shelfRow({
    variant: 'materials', finish: 'Birch', designName: null, priceCents: 25_000, shippingCents: null,
    render: { version: 1, title: 'Baltic Birch', items: [{ description: 'Baltic Birch Plywood 4x8', quantity: 5, unitCents: 4_000 }, { description: 'Edge banding', quantity: 2, unitCents: 2_500 }], sheet: null, delivery: 'none' },
    ...over,
  })

export type LinkCall = { op: 'rows' | 'orderOf' | 'productOf'; key: string }

/**
 * A stand-in for labs' tables as the checkout reads them (`deps.labs`; `deps.links` is its store): the rows of each link by token, the orders that hold a token, and which catalog
 * variants exist (with their product). A test sets them; `failNext` makes the next read throw once as a database
 * that did not answer (its text carries a token, as a driver's does).
 */
export function fakeLinks() {
  const state = {
    held: new Map<string, LinkRow[]>(),
    orders: new Map<string, { checkoutId: string | null; statusToken: string | null }>(),
    variants: new Map<string, string>([['v-ship', 'p-ship']]),
    calls: [] as LinkCall[],
    failNext: false,
    set(rows: LinkRow[]) {
      state.held.set(rows[0].token, rows)
    },
  }
  const failing = () => {
    if (!state.failNext) return
    state.failNext = false
    throw Object.assign(new Error('select … from shared_designs s where s.token = $1 params: AbCdEfGhIjKlMnOpQrStUv'), { name: 'NeonDbError' })
  }
  const store: LinkStore = {
    async rows(token) {
      state.calls.push({ op: 'rows', key: token })
      failing()
      return structuredClone(state.held.get(token) ?? [])
    },
    async orderOf(token) {
      state.calls.push({ op: 'orderOf', key: token })
      failing()
      return state.orders.get(token) ?? null
    },
    async productOf(variantId) {
      state.calls.push({ op: 'productOf', key: variantId })
      failing()
      return state.variants.get(variantId) ?? null
    },
  }
  return Object.assign(state, { store })
}

export type StripeCall =
  | { op: 'create'; id: string; request: ElementsSessionRequest }
  | { op: 'read'; id: string }
  | { op: 'update'; id: string; update: ElementsUpdate }
  | { op: 'expire'; id: string }

type HeldSession = {
  status: 'open' | 'complete' | 'expired'; clientSecret: string; request: ElementsSessionRequest; lines: { amount: number; quantity: number }[]; linesHash: string | null; rates: { id: string; amountCents: number }[]; hasAddress: boolean
  /** A discount code the customer applied on the page (applyCode): a share of the lines, and the promotion code it came from. */
  discount: { percentOff: number; promotionCodeId: string } | null
}

/** Stripe refusing the address itself, as the SDK throws it: an invalid request naming the shipping details. Its message quotes the address. */
export function addressRefusal(): Error {
  return Object.assign(new Error('Invalid address: Test Customer, 1 Test St'), { name: 'StripeInvalidRequestError', type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', code: 'customer_tax_location_invalid', param: 'collected_information[shipping_details][address]', statusCode: 400 })
}

/** A Stripe failure as the SDK throws one: its message quotes what was sent, which a log line must never carry. */
export function stripeFailure(): Error {
  return Object.assign(new Error('Invalid address: Test Customer, 1 Test St, cs_test_x_secret_y'), { name: 'StripeAPIError', type: 'StripeAPIError', rawType: 'api_error', code: 'fake_code', param: 'collected_information[shipping_details][address]', statusCode: 500 })
}

export function fakeStripe() {
  const sessions = new Map<string, HeldSession>()
  const calls: StripeCall[] = []
  let made = 0
  let rates = 0
  const state = {
    sessions,
    calls,
    /** Fails the next call of this kind once. `update-after`: Stripe APPLIES the update and then the call fails (a timeout: the answer is lost). */
    failNext: null as 'create' | 'read' | 'update' | 'update-after' | 'expire' | null,
    /** Refuses an update that carries an address, as Stripe refusing the address itself. */
    refuseAddress: false,
    /** Which rate an update selects: the first (as Stripe), the second, or none. */
    select: 'first' as 'first' | 'second' | 'none',
    /** Tax as a share of goods and shipping, so a total is never just our own sum. */
    taxRate: 0.1,
    /** Makes an update answer one rate fewer than it was sent. */
    dropRate: false,
    /** Stripe applies an update's lines and not its metadata: the adapter then refuses the answer (LinesHashNotKept). */
    dropHash: false,
    /**
     * The customer applies a discount code on the page (Stripe.js's applyPromotionCode: no call of ours carries it).
     * As Stripe: only a session made with `allow_promotion_codes` takes one. Every answer after it has the discount off
     * the total, the subtotal as it was, and the tax worked out on what is left.
     */
    applyCode(id: string, percentOff = 10, promotionCodeId = 'promo_fake1') {
      const session = sessions.get(id)
      if (!session || session.status !== 'open') throw new Error('The fake Stripe: no such open session.')
      if (session.request.allow_promotion_codes !== true) throw new Error('The fake Stripe: this session does not take promotion codes.')
      session.discount = { percentOff, promotionCodeId }
    },
    open: () => [...sessions].filter(([, session]) => session.status === 'open').map(([id]) => id),
    of: <Op extends StripeCall['op']>(op: Op) => calls.filter((call): call is Extract<StripeCall, { op: Op }> => call.op === op),
  }
  const failing = (kind: 'create' | 'read' | 'update' | 'expire') => {
    if (state.failNext !== kind) return
    state.failNext = null
    throw stripeFailure()
  }
  const linesOf = (items: ElementsSessionRequest['line_items']) => items.map((item) => ({ amount: item.price_data.unit_amount, quantity: item.quantity }))
  const ratesOf = (options: { shipping_rate_data: { fixed_amount: { amount: number } } }[]) => options.map((option) => ({ id: `shr_fake${++rates}`, amountCents: option.shipping_rate_data.fixed_amount.amount }))
  const payments: CheckoutPayments = {
    async createSession(request) {
      failing('create')
      const id = `cs_test_fake${++made}`
      calls.push({ op: 'create', id, request })
      sessions.set(id, { status: 'open', clientSecret: `${id}_secret_fake${made}`, request, lines: linesOf(request.line_items), linesHash: linesHashOf(request.metadata), rates: ratesOf(request.shipping_options ?? []), hasAddress: false, discount: null })
      return { id, clientSecret: `${id}_secret_fake${made}` }
    },
    async readSession(id): Promise<ElementsSession> {
      calls.push({ op: 'read', id })
      failing('read')
      const session = sessions.get(id)
      if (!session) return { status: 'gone', clientSecret: null, fingerprint: null, linesHash: null, selectedRateId: null, subtotalCents: null, hasShipTo: false, rateIds: [] }
      return {
        status: session.status, clientSecret: session.clientSecret, fingerprint: session.request.metadata.request_fingerprint ?? null, linesHash: session.linesHash, selectedRateId: session.rates[0]?.id ?? null,
        subtotalCents: session.lines.reduce((sum, line) => sum + line.amount * line.quantity, 0), hasShipTo: session.hasAddress, rateIds: session.rates.map((rate) => rate.id),
      }
    },
    async updateSession(id, update) {
      calls.push({ op: 'update', id, update })
      failing('update')
      const lostAnswer = state.failNext === 'update-after'
      if (lostAnswer) state.failNext = null
      const session = sessions.get(id)
      if (!session) throw new SessionNotOpen('gone')
      if (session.status !== 'open') throw new SessionNotOpen(session.status)
      if (state.refuseAddress && 'collected_information' in update) throw addressRefusal()
      if ('line_items' in update) session.lines = linesOf(update.line_items)
      // As Stripe: an update's metadata is merged into the session's (dropHash: the lines above were taken, the hash is not, and the adapter refuses the answer)
      if ('metadata' in update && state.dropHash) throw new LinesHashNotKept()
      if ('metadata' in update) session.linesHash = linesHashOf(update.metadata) ?? session.linesHash
      if ('collected_information' in update) {
        session.hasAddress = true
        session.rates = ratesOf(update.shipping_options)
      }
      if (lostAnswer) throw stripeFailure()
      const subtotalCents = session.lines.reduce((sum, line) => sum + line.amount * line.quantity, 0)
      const picked = state.select === 'none' ? null : (session.rates[state.select === 'second' ? 1 : 0] ?? null)
      const shippingCents = picked?.amountCents ?? 0
      // As Stripe: a discount comes off the lines (never the shipping), the subtotal stays as it was, and the tax is on what is left
      const discountCents = session.discount ? Math.round((subtotalCents * session.discount.percentOff) / 100) : 0
      const taxCents = session.hasAddress ? Math.round((subtotalCents - discountCents + shippingCents) * state.taxRate) : 0
      return { subtotalCents, discountCents, shippingCents, taxCents, totalCents: subtotalCents - discountCents + shippingCents + taxCents, rates: state.dropRate ? session.rates.slice(1) : session.rates, selectedRateId: picked?.id ?? null }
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

export type PromotionCall = PromotionCodeRequest

/**
 * A stand-in for Stripe's promotion codes (the welcome discount, the import of the codes already mailed): it keeps
 * every code it made, refuses a text that is already active as `taken` (without regard to case, as Stripe), and
 * records every request, so a test can say exactly what was asked. `next` queues answers that come first (a refusal,
 * or an Error to throw as a Stripe that could not be asked); `coupons` is what exists: a code under any other is refused.
 * A code is switched off by its id (`off` lists every id asked for, in order): it stays held, no longer active, and
 * its text can then be made anew. `lost` makes that many next creates MAKE the code and then fail (a timeout: the
 * answer is lost). The codes of a text are found with the subscriber each names (`finds` lists the texts asked for;
 * `findNext` queues errors to throw).
 */
/** What the real maker says of a taken text: the bare 400. */
const TAKEN_WHY = 'StripeInvalidRequestError (type invalid_request_error, HTTP 400)'

export function fakePromotionCodes(coupons: readonly string[] = ['fake-welcome-10']) {
  const made: { id: string; code: string; active: boolean; request: PromotionCodeRequest }[] = []
  const off: string[] = []
  const calls: PromotionCall[] = []
  const state = {
    made,
    calls,
    off,
    next: [] as (PromotionCodeAnswer | Error)[],
    lost: 0,
    finds: [] as string[],
    findNext: [] as Error[],
    /** A code that exists already (made by hand with no subscriber, or by an earlier run for one). */
    hold(code: string, subscriberId = '') {
      made.push({ id: `promo_fake${made.length + 1}`, code, active: true, request: { code, coupon: coupons[0] ?? '', expiresAt: new Date(0), subscriberId } })
    },
  }
  const codes: PromotionCodes = {
    async createPromotionCode(request) {
      calls.push(request)
      const queued = state.next.shift()
      if (queued instanceof Error) throw queued
      if (queued) return queued
      if (!coupons.includes(request.coupon)) return { kind: 'refused', why: 'StripeInvalidRequestError (type invalid_request_error, code resource_missing, param promotion[coupon], HTTP 404)' }
      if (made.some((one) => one.active && one.code.toLowerCase() === request.code.toLowerCase())) return { kind: 'taken', why: TAKEN_WHY }
      const id = `promo_fake${made.length + 1}`
      made.push({ id, code: request.code, active: true, request })
      if (state.lost > 0) {
        state.lost -= 1
        throw Object.assign(new Error('The fake Stripe: the answer was lost.'), { name: 'StripeConnectionError', type: 'StripeConnectionError' })
      }
      return { kind: 'made', id, code: request.code }
    },
    async findPromotionCodes(code) {
      state.finds.push(code)
      const failing = state.findNext.shift()
      if (failing) throw failing
      return made.filter((one) => one.code.toLowerCase() === code.toLowerCase()).map((one): FoundPromotionCode => ({ id: one.id, active: one.active, subscriberId: one.request.subscriberId === '' ? null : one.request.subscriberId }))
    },
    async deactivatePromotionCode(id) {
      off.push(id)
      const held = made.find((one) => one.id === id)
      if (!held) return { kind: 'refused', why: 'StripeInvalidRequestError (type invalid_request_error, code resource_missing, param promotion_code, HTTP 404)' }
      held.active = false
      return { kind: 'off' }
    },
  }
  return Object.assign(state, { codes })
}

/** The catalog the tests' carts are priced from: two products On the website, three variants for sale and one not. */
export const CATALOG: CartRows = {
  collections: [{ id: 'c1', title: 'Warped' }],
  products: [
    { id: 'p1', title: 'Shelf', optionNames: ['Wood'], collectionId: 'c1' },
    { id: 'p2', title: 'Stool', optionNames: [], collectionId: null },
  ],
  variants: [
    { id: 'v-oak', productId: 'p1', optionValues: ['Oak'], priceCents: 20_000, forSale: true },
    { id: 'v-birch', productId: 'p1', optionValues: ['Birch'], priceCents: 18_000, forSale: true },
    { id: 'v-walnut', productId: 'p1', optionValues: ['Walnut'], priceCents: 30_000, forSale: false },
    { id: 'v-stool', productId: 'p2', optionValues: [], priceCents: 4_500, forSale: true },
  ],
  photos: [{ id: 'f1', productId: 'p1', url: 'https://photos.test/shelf.jpg', pathname: 'catalog/shelf.jpg', width: 10, height: 10, isDimensions: false, variantId: null }],
}

/** What must never be in a log line or an error answer: the tests' secret, and what the tests use as a customer's. */
export const SECRET = 'unit-store-secret-not-real'
export const CUSTOMER = { name: 'Test Customer', email: 'test@example.test', phone: '512-555-0100', line1: '1 Test St', line2: 'Unit 9', city: 'Austin', state: 'TX', postal_code: '78701' }

export type FakeDeps = CheckoutDeps & { logs: string[]; db: ReturnType<typeof fakeRows>; stripe: ReturnType<typeof fakeStripe>; labs: ReturnType<typeof fakeLinks>; minted: { checkoutId: string; orderId: string; projectId: string; statusToken: string }[]; at: { now: Date }; tax: TaxSettings; quote: { rates: RateSource } }

/** A whole set of dependencies with nothing real in it. `over` replaces any of them. */
export function fakeDeps(over: Partial<CheckoutDeps> = {}, seed: CheckoutRow[] = []): FakeDeps {
  const logs: string[] = []
  const db = fakeRows(seed)
  const stripe = fakeStripe()
  const labs = fakeLinks()
  const minted: FakeDeps['minted'] = []
  const at = { now: new Date('2026-12-16T10:00:00Z') }
  const tax: TaxSettings = { tax: true, pickupLocation: 'taxloc_unit' }
  const quote: { rates: RateSource } = { rates: { quote: async () => [{ kind: 'carrier', label: 'Ground', amountCents: 6_200, minDays: 3, maxDays: 5 }, { kind: 'carrier', label: 'Air', amountCents: 14_800 }] } }
  const hex = (n: number) => n.toString(16).padStart(12, '0')
  return {
    secret: SECRET,
    siteUrl: 'https://www.site.test',
    payments: stripe.payments,
    publishableKey: 'pk_test_unitPublishable',
    apiVersion: '2026-11-18.endive',
    settings: async () => ({ ...tax }),
    catalog: async (ids) => ({ ...CATALOG, variants: CATALOG.variants.filter((variant) => ids.includes(variant.id)) }),
    photos: { origin: null, backup: false, manifest: {} },
    rows: db.rows,
    links: labs.store,
    // An office order behind its pay token (payOrderFakes.ts); a test of one hands in its own
    orders: fakeOrders(fakeOrderStripe()).store,
    rates: { quote: (lines, address, signal, budget) => quote.rates.quote(lines, address, signal, budget) },
    mint: () => {
      const n = minted.length + 1
      const ids = { checkoutId: `00000000-0000-4000-8000-${hex(n)}`, orderId: `10000000-0000-4000-8000-${hex(n)}`, projectId: `20000000-0000-4000-8000-${hex(n)}`, statusToken: `statusTokenNumber${String(n).padStart(3, '0')}AbCdEfGhIjKl` }
      minted.push(ids)
      return ids
    },
    now: () => at.now,
    log: (line) => {
      logs.push(line)
    },
    ...over,
    logs, db, stripe, labs, minted, at, tax, quote,
  }
}

/**
 * Nothing a log line may hold is in these: the secret, any client secret or status token made so far, any
 * session's whole id, or anything of the customer's. Call it at the end of a test that made a failure.
 */
export function expectCleanLogs(deps: FakeDeps): void {
  const never = [
    SECRET, 'Bearer', '_secret_', ...Object.values(CUSTOMER).filter((value) => value !== 'TX'),
    // a checkout's id is its holder's bearer: a log line names it by its last 6 characters, never whole
    ...deps.minted.flatMap((ids) => [ids.statusToken, ids.checkoutId]),
    ...[...deps.db.held.keys()],
    // a link's token is its holder's bearer: never in a log line, however it failed
    ...[...deps.labs.held.keys()],
    ...deps.labs.orders.values().map((order) => order.statusToken ?? '').filter((token) => token !== ''),
    ...[...deps.stripe.sessions].flatMap(([id, session]) => [id, session.clientSecret]),
    'params:', 'Invalid address',
  ]
  for (const line of deps.logs) {
    for (const secret of never) expect(line, `a log line holds what it must not: ${secret.slice(0, 4)}…`).not.toContain(secret)
    // one line, and short: never a dumped object or a stack
    expect(line).not.toContain('\n')
    expect(line.length).toBeLessThan(200)
  }
}
