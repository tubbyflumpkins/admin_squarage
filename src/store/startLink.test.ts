// @vitest-environment node
import { CHECKOUT_SECONDS } from './checkout'
import { createTurns, storeLimits } from './checkoutCore'
import { CUSTOMER, SECRET, expectCleanLogs, fakeDeps, invoiceRow, shelfRow, stripeFailure, type FakeDeps } from './checkoutFakes'
import { linkFingerprint, type LinkRow } from './link'
import { createShippingHandler } from './shipping'
import { createStartHandler, type StartInput } from './start'

// The start call for a custom link (`source: { kind: 'link', token, option }`): the refusals, what is frozen, the
// one open checkout per link, the reuse and the fingerprint, the delivery shape, and the per-link limit.

const BEARER = `Bearer ${SECRET}`
const TOKEN = shelfRow().token
const link = (over: Record<string, unknown> = {}, option = 1) => ({ source: { kind: 'link', token: TOKEN, option }, delivery: 'ship', ...over })

function setup() {
  const limits = storeLimits()
  const turns = createTurns()
  const start = createStartHandler(limits, turns)
  const shipping = createShippingHandler(limits, turns)
  const ask = (deps: FakeDeps, body: unknown, over: Partial<StartInput> = {}) => start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body, ...over }, deps)
  return { ask, shipping }
}

type Started = {
  checkoutId: string; statusToken: string; clientSecret: string; delivery: string; lines: Record<string, unknown>[]; subtotalCents: number; changes: unknown[]
  shipping: { mode: string; amountCents?: number }; shipTo: unknown; options: { id: string; kind: string; label: string; amountCents: number }[]; selectedId: string | null
}
const body = (answer: { body: unknown }) => answer.body as Started

/** Labs' rows set, then a deps with them. */
function withLink(rows: LinkRow[] = [shelfRow()], over: Parameters<typeof fakeDeps>[0] = {}) {
  const deps = fakeDeps(over)
  deps.labs.set(rows)
  return deps
}

const NOT_FOUND = { status: 404, body: { problem: 'not_found' } }

describe('what is refused, all in one body', () => {
  test('an unknown token, a revoked link, an option that does not exist, another currency and an unreadable price answer the same, and nothing is made', async () => {
    const { ask } = setup()
    const cases: [string, FakeDeps, Record<string, unknown>][] = [
      ['unknown token', fakeDeps(), link()],
      ['revoked link', withLink([shelfRow({ status: 'revoked' }), shelfRow({ optionNumber: 2, status: 'revoked' })]), link()],
      ['revoked_at set', withLink([shelfRow({ revokedAt: '2026-12-01 10:00:00' })]), link()],
      ['no such option', withLink(), link({}, 3)],
      ['option 0', withLink(), link({}, 0)],
      ['not US dollars', withLink([shelfRow({ currency: 'CAD' })]), link()],
      ['price unreadable', withLink([shelfRow({ priceCents: '12.50' })]), link()],
      ['an invoice whose lines do not add up', withLink([invoiceRow({ priceCents: 1 })]), link()],
    ]
    for (const [what, deps, request] of cases) {
      expect(await ask(deps, request), what).toEqual(NOT_FOUND)
      expect(deps.stripe.calls, what).toEqual([])
      expect([...deps.db.held.values()], what).toEqual([])
      expectCleanLogs(deps)
    }
  })

  test('no sign in the answer of which it was: the same headers and the same keys', async () => {
    const { ask } = setup()
    const a = await ask(fakeDeps(), link())
    const b = await ask(withLink([shelfRow({ status: 'revoked' })]), link())
    const c = await ask(withLink(), link({}, 9))
    expect(JSON.stringify(a)).toBe(JSON.stringify(b))
    expect(JSON.stringify(a)).toBe(JSON.stringify(c))
  })

  test('a token that is not a token at all is invalid, as a body that is not the request', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    for (const bad of [{ source: { kind: 'link', token: '', option: 1 }, delivery: 'ship' }, { source: { kind: 'link', token: 'x'.repeat(65), option: 1 }, delivery: 'ship' }, { source: { kind: 'link', token: TOKEN, option: 1.5 }, delivery: 'ship' }, { source: { kind: 'link', token: TOKEN, option: -1 }, delivery: 'ship' }, { source: { kind: 'link', token: TOKEN }, delivery: 'ship' }]) {
      expect((await ask(deps, bad)).status).toBe(422)
    }
    expect(deps.labs.calls).toEqual([])
  })

  test('the database not answering is retry, with the token in no log line', async () => {
    const { ask } = setup()
    const deps = withLink()
    deps.labs.failNext = true
    expect(await ask(deps, link())).toEqual({ status: 503, body: { problem: 'retry' } })
    expectCleanLogs(deps)
    expect(deps.logs.length).toBe(1)
    expect(deps.stripe.calls).toEqual([])
  })

  test('a refused link ends its open checkouts: a revoked link is not left payable', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.labs.set([shelfRow({ status: 'revoked' })])
    expect(await ask(deps, link({ checkoutId: first.checkoutId }))).toEqual(NOT_FOUND)
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
    expect(deps.stripe.open()).toEqual([])
    expectCleanLogs(deps)
  })
})

describe('the website always sends ship for a link; the link decides', () => {
  test('the answer has the same keys as a cart\'s, with null variant ids, for a shelf, an invoice (pickup shape) and a shipped invoice', async () => {
    const { ask } = setup()
    const cartDeps = fakeDeps()
    const cart = await ask(cartDeps, { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' })
    const keys = Object.keys(cart.body as object).sort()
    const shipped = invoiceRow({ shippingCents: 4_000 })
    ;(shipped.render as { delivery: string }).delivery = 'fixed'
    for (const rows of [[shelfRow()], [invoiceRow()], [shipped]]) {
      const answer = await ask(withLink(rows), link({ delivery: 'ship' }))
      expect(answer.status).toBe(200)
      expect(Object.keys(answer.body as object).sort()).toEqual(keys)
      expect(body(answer).lines.every((line) => line.variantId === null)).toBe(true)
    }
    expect(body(await ask(withLink([invoiceRow()]), link({ delivery: 'ship' }))).shipping).toEqual({ mode: 'pickup' })
  })
})

describe('a link already paid', () => {
  test('is closed with the status token only when the request names the checkout that was paid', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    // the webhook made the order from that checkout
    deps.labs.orders.set(TOKEN, { checkoutId: first.checkoutId, statusToken: first.statusToken })
    deps.db.touch(first.checkoutId, { status: 'completed' })
    expect(await ask(deps, link({ checkoutId: first.checkoutId }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    // a caller holding only the link's token: closed, and no token
    expect(await ask(deps, link())).toEqual({ status: 409, body: { problem: 'closed' } })
    // a caller naming another checkout: no token either
    expect(await ask(deps, link({ checkoutId: '99999999-9999-4999-8999-999999999999' }))).toEqual({ status: 409, body: { problem: 'closed' } })
    // another option of the paid link is closed too
    expect(await ask(deps, link({ checkoutId: first.checkoutId }, 7))).toMatchObject({ status: 409, body: { problem: 'closed' } })
  })

  test('is closed when an order holds the token though labs has not marked a row paid yet, and when labs marked it paid by hand with no order', async () => {
    const { ask } = setup()
    const held = withLink()
    held.labs.orders.set(TOKEN, { checkoutId: null, statusToken: null })
    expect(await ask(held, link())).toEqual({ status: 409, body: { problem: 'closed' } })
    const byHand = withLink([shelfRow({ status: 'paid' }), shelfRow({ optionNumber: 2, status: 'revoked' })])
    expect(await ask(byHand, link({}, 2))).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(held.stripe.calls).toEqual([])
    expect(byHand.stripe.calls).toEqual([])
  })

  test('an order made by hand names no checkout: a caller\'s checkoutId does not match it', async () => {
    const { ask } = setup()
    const deps = withLink()
    deps.labs.orders.set(TOKEN, { checkoutId: null, statusToken: 'handMadeStatusTokenAbCdEfGhIjKlMn' })
    expect(await ask(deps, link({ checkoutId: '99999999-9999-4999-8999-999999999999' }))).toEqual({ status: 409, body: { problem: 'closed' } })
  })

  test('a checkout whose session Stripe says is paid, while the webhook has not landed, is closed when it is ended for a new one', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.stripe.sessions.get(deps.db.held.get(first.checkoutId)!.sessionId!)!.status = 'complete'
    // the same option asked again: the reuse reads Stripe, which says paid
    expect(await ask(deps, link({ checkoutId: first.checkoutId }))).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    // another option, the caller not naming that checkout: closed, no token, and no new session
    expect(await ask(deps, link({}, 1))).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(deps.stripe.of('create')).toHaveLength(1)
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('open')
  })
})

describe('a new link checkout', () => {
  test('freezes the option as the link says it is: one line at the price, its row kind link with the token, option and fingerprint', async () => {
    const { ask } = setup()
    const deps = withLink()
    const answer = await ask(deps, link())
    expect(answer.status).toBe(200)
    const got = body(answer)
    expect(got.delivery).toBe('ship')
    expect(got.subtotalCents).toBe(120_000)
    expect(got.lines).toEqual([{ variantId: null, title: 'Warped Console', variantTitle: 'Console / Walnut', quantity: 1, unitCents: 120_000, lineCents: 120_000, imageSrc: null }])
    expect(got.changes).toEqual([])
    expect(got.shipping).toEqual({ mode: 'calculated' })
    expect(got).toMatchObject({ shipTo: null, options: [], selectedId: null })
    expect(answer.body).toMatchObject({ publishableKey: 'pk_test_unitPublishable' })
    // the contact the row was made with: the link's customer by name, never their email; what the request typed wins
    expect(answer.body).toMatchObject({ contact: { name: 'Link Customer', phone: null } })
    expect(JSON.stringify(answer.body)).not.toContain('link.customer@example.test')
    const typed = await ask(withLink(), link({ contact: { name: 'Typed Name', phone: '512-555-0199' } }))
    expect(typed.body).toMatchObject({ contact: { name: 'Typed Name', phone: '512-555-0199' } })

    const row = deps.db.held.get(got.checkoutId)!
    expect(row).toMatchObject({ kind: 'link', status: 'open', shareToken: TOKEN, shareOption: 1, shareFingerprint: linkFingerprint(shelfRow()), subtotalCents: 120_000, delivery: 'ship', shipTo: null, offers: null })
    expect(row.lines).toEqual([{ variantId: null, productId: null, title: 'Warped Console', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 120_000, fromStock: false, imageSrc: null, officeTitle: 'Tall Wave, Console / Walnut' }])
    expect(row.expiresAt.getTime()).toBe(deps.at.now.getTime() + CHECKOUT_SECONDS * 1000)
    // the session holds that line, and nothing says the link
    const [made] = deps.stripe.of('create')
    expect(made.request.line_items).toHaveLength(1)
    expect(made.request.line_items[0]).toMatchObject({ quantity: 1, price_data: { unit_amount: 120_000, product_data: { name: 'Warped Console, Console / Walnut' } } })
    expect(JSON.stringify(made.request)).not.toContain(TOKEN)
    expect(made.request.metadata).toMatchObject({ order_id: row.orderId, checkout_id: row.id })
    expectCleanLogs(deps)
  })

  test('shipping.mode: calculated, fixed (with its amount), free', async () => {
    const { ask } = setup()
    const mode = async (shippingCents: unknown) => body(await ask(withLink([shelfRow({ shippingCents })]), link())).shipping
    expect(await mode(null)).toEqual({ mode: 'calculated' })
    expect(await mode(18_500)).toEqual({ mode: 'fixed', amountCents: 18_500 })
    expect(await mode(0)).toEqual({ mode: 'free' })
  })

  test('the option is found by its number: the second of two', async () => {
    const { ask } = setup()
    const deps = withLink([shelfRow({ optionNumber: 1 }), shelfRow({ optionNumber: 2, priceCents: 90_000, finish: 'Oak', designName: 'Tall Wave Two' })])
    const got = body(await ask(deps, link({}, 2)))
    expect(got.subtotalCents).toBe(90_000)
    expect(got.lines[0]).toMatchObject({ title: 'Warped Console', variantTitle: 'Option 2 / Console / Oak' })
    expect(deps.db.held.get(got.checkoutId)?.lines[0].officeTitle).toBe('Tall Wave Two, Console / Oak')
    expect(JSON.stringify(got)).not.toContain('Tall Wave')
    expect(deps.db.held.get(got.checkoutId)).toMatchObject({ shareOption: 2, shareFingerprint: linkFingerprint(shelfRow({ optionNumber: 2, priceCents: 90_000, finish: 'Oak', designName: 'Tall Wave Two' })) })
  })

  test('an invoice is its own lines, from stock, and a pickup shape: no address, the studio taxes it', async () => {
    const { ask } = setup()
    const deps = withLink([invoiceRow()])
    const answer = await ask(deps, link({ delivery: 'pickup' }))
    expect(answer.status).toBe(200)
    const got = body(answer)
    expect(got.delivery).toBe('pickup')
    expect(got.shipping).toEqual({ mode: 'pickup' })
    expect(got.lines.map((line) => [line.title, line.quantity, line.unitCents])).toEqual([['Baltic Birch Plywood 4x8', 5, 4_000], ['Edge banding', 2, 2_500]])
    expect(got.subtotalCents).toBe(25_000)
    const row = deps.db.held.get(got.checkoutId)!
    expect(row.lines.every((line) => line.fromStock && line.variantId === null && line.productId === null)).toBe(true)
    const [made] = deps.stripe.of('create')
    expect(made.request.shipping_address_collection).toBeUndefined()
    expect(made.request.shipping_options).toEqual([expect.objectContaining({ shipping_rate_data: expect.objectContaining({ display_name: 'Pickup' }) })])
  })

  test('an invoice with delivery none is the pickup shape whatever delivery the request names (the link decides)', async () => {
    const { ask } = setup()
    expect(body(await ask(withLink([invoiceRow()]), link({ delivery: 'ship' }))).delivery).toBe('pickup')
  })

  test('with the tax switch on and no tax location set, that pickup is refused as a cart\'s pickup is: retry, nothing made', async () => {
    const { ask } = setup()
    const deps = withLink([invoiceRow()], { settings: async () => ({ tax: true, pickupLocation: null }) })
    expect(await ask(deps, link())).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.stripe.calls).toEqual([])
    expect([...deps.db.held.values()]).toEqual([])
    // switched off, it starts
    const off = withLink([invoiceRow()], { settings: async () => ({ tax: false, pickupLocation: null }) })
    expect((await ask(off, link())).status).toBe(200)
  })

  test('a shelf link\'s customer is not offered Pick up: 422 invalid, nothing made; an invoice that ships is not either', async () => {
    const { ask } = setup()
    const shelf = withLink()
    expect(await ask(shelf, link({ delivery: 'pickup' }))).toEqual({ status: 422, body: { problem: 'invalid' } })
    expect(shelf.stripe.calls).toEqual([])
    expect([...shelf.db.held.values()]).toEqual([])
    const row = invoiceRow({ shippingCents: 4_000 })
    ;(row.render as { delivery: string }).delivery = 'fixed'
    const shipped = withLink([row])
    expect(await ask(shipped, link({ delivery: 'pickup' }))).toEqual({ status: 422, body: { problem: 'invalid' } })
    expect(body(await ask(shipped, link())).shipping).toEqual({ mode: 'fixed', amountCents: 4_000 })
  })

  test('the link\'s customer fills the contact where the request gives none; what the request gives wins', async () => {
    const { ask } = setup()
    const deps = withLink()
    const none = body(await ask(deps, link()))
    expect(deps.db.held.get(none.checkoutId)?.contact).toEqual({ name: 'Link Customer', email: 'link.customer@example.test', phone: null })
    const some = body(await ask(deps, link({ contact: { name: CUSTOMER.name, phone: CUSTOMER.phone } })))
    expect(deps.db.held.get(some.checkoutId)?.contact).toEqual({ name: CUSTOMER.name, email: 'link.customer@example.test', phone: CUSTOMER.phone })
  })

  test('a link\'s email that is not an email is not carried over', async () => {
    const { ask } = setup()
    const deps = withLink([shelfRow({ customerEmail: 'not an email' })])
    const got = body(await ask(deps, link()))
    expect(deps.db.held.get(got.checkoutId)?.contact.email).toBeNull()
  })

  test('Stripe not making the session ends the new row and answers retry; the row is not left open', async () => {
    const { ask } = setup()
    const deps = withLink()
    deps.stripe.failNext = 'create'
    expect(await ask(deps, link())).toEqual({ status: 503, body: { problem: 'retry' } })
    expect([...deps.db.held.values()].map((row) => row.status)).toEqual(['expired'])
    expectCleanLogs(deps)
  })
})

describe('one open checkout per link', () => {
  test('starting another option ends the first checkout and its session, before the new one is made', async () => {
    const { ask } = setup()
    const deps = withLink([shelfRow({ optionNumber: 1 }), shelfRow({ optionNumber: 2, priceCents: 90_000 })])
    const first = body(await ask(deps, link({}, 1)))
    const firstSession = deps.db.held.get(first.checkoutId)!.sessionId!
    const second = body(await ask(deps, link({ checkoutId: first.checkoutId }, 2)))
    expect(second.checkoutId).not.toBe(first.checkoutId)
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
    expect(deps.stripe.sessions.get(firstSession)?.status).toBe('expired')
    expect(deps.stripe.open()).toHaveLength(1)
    expect([...deps.db.held.values()].filter((row) => row.status === 'open')).toHaveLength(1)
    // the order of it: the old session was expired before the new one was created
    const ops = deps.stripe.calls.filter((call) => call.op === 'expire' || call.op === 'create').map((call) => call.op)
    expect(ops).toEqual(['create', 'expire', 'create'])
    expectCleanLogs(deps)
  })

  test('another browser (no checkoutId) does the same', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    const other = body(await ask(deps, link(), { clientIp: '203.0.113.9' }))
    expect(other.checkoutId).not.toBe(first.checkoutId)
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
    expect(deps.stripe.open()).toHaveLength(1)
  })

  test('two starts at once for one link leave one open checkout', async () => {
    const { ask } = setup()
    const deps = withLink()
    const [a, b] = await Promise.all([ask(deps, link()), ask(deps, link(), { clientIp: '203.0.113.9' })])
    expect([a.status, b.status]).toEqual([200, 200])
    expect([...deps.db.held.values()].filter((row) => row.status === 'open')).toHaveLength(1)
    expect(deps.stripe.open()).toHaveLength(1)
  })

  test('another link\'s checkouts are not touched', async () => {
    const { ask } = setup()
    const other = shelfRow({ token: 'ZyXwVuTsRqPoNmLkJiHgFe' })
    const deps = withLink()
    deps.labs.set([other])
    const mine = body(await ask(deps, link()))
    const theirs = body(await ask(deps, { source: { kind: 'link', token: other.token, option: 1 }, delivery: 'ship' }))
    expect(deps.db.held.get(mine.checkoutId)?.status).toBe('open')
    expect(deps.db.held.get(theirs.checkoutId)?.status).toBe('open')
    // and a cart's checkout is not a link's
    const cart = body(await ask(deps, { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' }))
    expect(deps.db.held.get(cart.checkoutId)?.status).toBe('open')
    expect(deps.db.held.get(mine.checkoutId)?.status).toBe('open')
  })

  test('Stripe not answering when the old session is to be ended: retry, and no new session is made', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.stripe.failNext = 'expire'
    expect(await ask(deps, link(), { clientIp: '203.0.113.9' })).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.stripe.of('create')).toHaveLength(1)
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('open')
    expectCleanLogs(deps)
    // the next call ends it and goes on
    expect((await ask(deps, link(), { clientIp: '203.0.113.9' })).status).toBe(200)
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
  })

  test('a row written under the ending (its marker moved) is read again and ended', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.db.loseChange = deps.db.changes + 1
    expect((await ask(deps, link(), { clientIp: '203.0.113.9' })).status).toBe(200)
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
  })
})

describe('the same checkout again', () => {
  test('its checkoutId, the same link and option, the link unchanged: the same session, asked of Stripe only a read', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = await ask(deps, link())
    const id = body(first).checkoutId
    const again = await ask(deps, link({ checkoutId: id }))
    expect(again.body).toEqual(first.body)
    expect(deps.stripe.of('create')).toHaveLength(1)
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['create', 'read'])
    expect([...deps.db.held.values()]).toHaveLength(1)
    // the link's customer is not written over what was typed since
    deps.db.touch(id, { contact: { name: 'Typed Name', email: null, phone: null } })
    await ask(deps, link({ checkoutId: id }))
    expect(deps.db.held.get(id)?.contact.name).toBe('Typed Name')
  })

  test('with an address stored it is reused and its offers stay', async () => {
    const { ask, shipping } = setup()
    const deps = withLink([shelfRow({ shippingCents: 18_500 })])
    const id = body(await ask(deps, link())).checkoutId
    const quoted = await shipping({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', checkoutId: id, body: { name: CUSTOMER.name, address: { line1: CUSTOMER.line1, city: CUSTOMER.city, state: 'TX', postal_code: CUSTOMER.postal_code, country: 'US' } } }, deps)
    expect(quoted.status).toBe(200)
    const again = body(await ask(deps, link({ checkoutId: id })))
    expect(again.shipTo).toMatchObject({ name: CUSTOMER.name })
    expect(again.options).toEqual([expect.objectContaining({ kind: 'fixed', label: 'Shipping', amountCents: 18_500 })])
    expect(deps.stripe.of('update')).toHaveLength(1)
  })

  test('a checkout of another link, or another option, is not this one: a new checkout, the old one ended, nothing of it said', async () => {
    const { ask } = setup()
    const deps = withLink([shelfRow({ optionNumber: 1 }), shelfRow({ optionNumber: 2 })])
    const first = body(await ask(deps, link({}, 1)))
    const next = body(await ask(deps, link({ checkoutId: first.checkoutId }, 2)))
    expect(next.checkoutId).not.toBe(first.checkoutId)
    expect(JSON.stringify(next)).not.toContain(first.statusToken)
  })

  test('a cart\'s checkout named in a link\'s request is not reused, and is left as it is', async () => {
    const { ask } = setup()
    const deps = withLink()
    const cart = body(await ask(deps, { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' }))
    const before = structuredClone(deps.db.held.get(cart.checkoutId))
    const next = body(await ask(deps, link({ checkoutId: cart.checkoutId })))
    expect(next.checkoutId).not.toBe(cart.checkoutId)
    expect(deps.db.held.get(cart.checkoutId)).toEqual(before)
  })

  test('an old checkout whose session is over, or whose four hours are, is ended and a new one made', async () => {
    const { ask } = setup()
    for (const how of ['clock', 'stripe'] as const) {
      const deps = withLink()
      const first = body(await ask(deps, link()))
      const old = deps.db.held.get(first.checkoutId)!.sessionId!
      if (how === 'clock') deps.at.now = new Date(deps.at.now.getTime() + CHECKOUT_SECONDS * 1000)
      if (how === 'stripe') deps.stripe.sessions.get(old)!.status = 'expired'
      const next = body(await ask(deps, link({ checkoutId: first.checkoutId })))
      expect(next.checkoutId, how).not.toBe(first.checkoutId)
      expect(deps.db.held.get(first.checkoutId)?.status, how).toBe('expired')
    }
  })
})

describe('a link changed since the checkout was made', () => {
  test('re-priced: the old session is expired and its row ended, a new checkout holds the new price, and the answer says the price moved', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    const oldSession = deps.db.held.get(first.checkoutId)!.sessionId!
    deps.labs.set([shelfRow({ priceCents: 110_000 })])
    const next = body(await ask(deps, link({ checkoutId: first.checkoutId })))
    expect(next.checkoutId).not.toBe(first.checkoutId)
    expect(next.subtotalCents).toBe(110_000)
    expect(next.changes).toEqual([{ variantId: null, reason: 'price' }])
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
    expect(deps.stripe.sessions.get(oldSession)?.status).toBe('expired')
    expect(deps.db.held.get(next.checkoutId)).toMatchObject({ subtotalCents: 110_000, shareFingerprint: linkFingerprint(shelfRow({ priceCents: 110_000 })), status: 'open' })
    expect(deps.stripe.open()).toHaveLength(1)
    // asked again with the new checkout: reused, with no change to say
    expect(body(await ask(deps, link({ checkoutId: next.checkoutId }))).changes).toEqual([])
  })

  test.each([
    ['another finish', { finish: 'Oak' }],
    ['another shipping amount', { shippingCents: 5_000 }],
    ['another ships like', { shipsLikeVariantId: 'v-other' }],
    ['another render', { render: { width: 60 } }],
    ['another shipping weight', { shippingWeightLb: 99 }],
  ] as [string, Partial<LinkRow>][])('%s: not reused, a new checkout with no price change to say', async (_, change) => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.labs.set([shelfRow(change)])
    const next = body(await ask(deps, link({ checkoutId: first.checkoutId })))
    expect(next.checkoutId).not.toBe(first.checkoutId)
    expect(next.changes).toEqual([])
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
  })

  test('a notes or customer change is not a change (they are not in the fingerprint)', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.labs.set([shelfRow({ customerName: 'Someone Else' })])
    expect(body(await ask(deps, link({ checkoutId: first.checkoutId }))).checkoutId).toBe(first.checkoutId)
  })

  test('revoked: refused as a link that is not there, with the old session ended', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.labs.set([shelfRow({ status: 'revoked', revokedAt: '2026-12-16 09:00:00' })])
    expect(await ask(deps, link({ checkoutId: first.checkoutId }))).toEqual(NOT_FOUND)
    expect(deps.stripe.open()).toEqual([])
  })

  test('re-priced while the old session was being paid: closed, and no new session', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.stripe.sessions.get(deps.db.held.get(first.checkoutId)!.sessionId!)!.status = 'complete'
    deps.labs.set([shelfRow({ priceCents: 110_000 })])
    const reuse = await ask(deps, link({ checkoutId: first.checkoutId }))
    expect(reuse).toEqual({ status: 409, body: { problem: 'closed', statusToken: first.statusToken } })
    expect(deps.stripe.of('create')).toHaveLength(1)
  })
})

describe('the limit per link', () => {
  test('20 start calls a minute for one link, whoever asks; another link, and a minute later, are not held up', async () => {
    const { ask } = setup()
    const deps = withLink()
    const other = shelfRow({ token: 'ZyXwVuTsRqPoNmLkJiHgFe' })
    deps.labs.set([other])
    for (let n = 0; n < 20; n++) expect((await ask(deps, link(), { clientIp: `203.0.113.${n + 10}` })).status).toBe(200)
    expect(await ask(deps, link(), { clientIp: '203.0.113.99' })).toEqual({ status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': '60' } })
    expect((await ask(deps, { source: { kind: 'link', token: other.token, option: 1 }, delivery: 'ship' }, { clientIp: '203.0.113.98' })).status).toBe(200)
    deps.at.now = new Date(deps.at.now.getTime() + 61_000)
    expect((await ask(deps, link(), { clientIp: '203.0.113.99' })).status).toBe(200)
  })

  test('counts unknown tokens too (guessing is not free), and a cart is not counted against any link', async () => {
    const { ask } = setup()
    const deps = fakeDeps()
    for (let n = 0; n < 20; n++) expect((await ask(deps, link(), { clientIp: `203.0.113.${n + 10}` })).status).toBe(404)
    expect((await ask(deps, link(), { clientIp: '203.0.113.99' })).status).toBe(429)
  })
})

test('a logging failure path never holds the token, a status token or a customer field', async () => {
  const { ask } = setup()
  const deps = withLink()
  deps.db.failNext = 'insert'
  expect((await ask(deps, link())).status).toBe(503)
  deps.stripe.failNext = 'create'
  expect((await ask(deps, link())).status).toBe(503)
  expectCleanLogs(deps)
  expect(stripeFailure()).toBeInstanceOf(Error)
})

describe('ending another checkout of the link follows its session', () => {
  /** Makes the row's session a NEW one right after the first expiry (as a shipping call's replace or a start's replace would), `times` times. */
  function replacedUnderTheEnd(deps: FakeDeps, id: string, times: number) {
    const original = deps.stripe.payments.expireSession
    const [made] = deps.stripe.of('create')
    let left = times
    deps.payments = {
      ...deps.stripe.payments,
      expireSession: async (session) => {
        const closed = await original(session)
        if (left > 0 && deps.db.held.get(id)?.sessionId === session) {
          left -= 1
          const next = await deps.stripe.payments.createSession(made.request)
          deps.db.touch(id, { sessionId: next.id })
        }
        return closed
      },
    }
  }

  test('a session stored under the end is expired too before the row is ended: no ended row with a payable session', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    replacedUnderTheEnd(deps, first.checkoutId, 1)
    expect((await ask(deps, link(), { clientIp: '203.0.113.9' })).status).toBe(200)
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
    // only the new checkout's session is open
    expect(deps.stripe.open()).toHaveLength(1)
    expect(deps.stripe.open()[0]).toBe([...deps.db.held.values()].find((row) => row.status === 'open')?.sessionId)
    expectCleanLogs(deps)
  })

  test('a row that keeps getting a new session is not ended: retry after 3 tries, the row left open, and no new checkout is made', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    replacedUnderTheEnd(deps, first.checkoutId, 99)
    const before = [...deps.db.held.keys()].length
    expect(await ask(deps, link(), { clientIp: '203.0.113.9' })).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('open')
    expect([...deps.db.held.keys()]).toHaveLength(before)
    expect(deps.stripe.of('expire')).toHaveLength(3)
  })
})

describe('a link held by an order made by hand', () => {
  test('is closed, and its open checkouts and sessions are ended first', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.labs.orders.set(TOKEN, { checkoutId: null, statusToken: null })
    expect(await ask(deps, link(), { clientIp: '203.0.113.9' })).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
    expect(deps.stripe.open()).toEqual([])
  })
})

describe('what is refused ends only what it makes unpayable', () => {
  test('a link labs marked paid by hand: its open checkouts and sessions are ended first, then closed', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.labs.set([shelfRow({ status: 'paid' })])
    expect(await ask(deps, link({}, 1), { clientIp: '203.0.113.9' })).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
    expect(deps.stripe.open()).toEqual([])
  })

  test('an option that does not exist on a live link ends nothing; a revoked option ends its own checkouts only', async () => {
    const { ask } = setup()
    const deps = withLink([shelfRow({ optionNumber: 1 }), shelfRow({ optionNumber: 2 })])
    const one = body(await ask(deps, link({}, 1)))
    expect(await ask(deps, link({}, 9), { clientIp: '203.0.113.9' })).toEqual(NOT_FOUND)
    expect(deps.db.held.get(one.checkoutId)?.status).toBe('open')
    expect(deps.stripe.open()).toHaveLength(1)
    // option 2 is revoked while the customer holds option 1's checkout: option 1's stays
    deps.labs.set([shelfRow({ optionNumber: 1 }), shelfRow({ optionNumber: 2, status: 'revoked' })])
    expect(await ask(deps, link({}, 2), { clientIp: '203.0.113.9' })).toEqual(NOT_FOUND)
    expect(deps.db.held.get(one.checkoutId)?.status).toBe('open')
    // and revoked option 1 ends option 1's
    deps.labs.set([shelfRow({ optionNumber: 1, status: 'revoked' }), shelfRow({ optionNumber: 2 })])
    expect(await ask(deps, link({}, 1), { clientIp: '203.0.113.9' })).toEqual(NOT_FOUND)
    expect(deps.db.held.get(one.checkoutId)?.status).toBe('expired')
  })
})

describe('the link is read inside its turn', () => {
  test('a start that waited acts on the link as it is when its turn comes: paid meanwhile is closed, and no session is made for it', async () => {
    const { ask } = setup()
    const deps = withLink()
    const original = deps.stripe.payments.createSession
    deps.payments = {
      ...deps.stripe.payments,
      createSession: async (request) => {
        const made = await original(request)
        // while the first start is making its session, the link is paid
        deps.labs.orders.set(TOKEN, { checkoutId: null, statusToken: null })
        return made
      },
    }
    const [a, b] = await Promise.all([ask(deps, link()), ask(deps, link(), { clientIp: '203.0.113.9' })])
    expect(a.status).toBe(200)
    expect(b).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(deps.stripe.of('create')).toHaveLength(1)
  })
})

describe('an invoice too long for the website', () => {
  const lines = (n: number) => ({ version: 1, title: 'x', items: Array.from({ length: n }, (_, at) => ({ description: `Item ${at}`, quantity: 1, unitCents: 100 })), sheet: null, delivery: 'none' })

  test('51 lines are refused as a link that cannot be paid here, the same 404, with a task naming the link by six characters; 50 are fine', async () => {
    const { ask } = setup()
    const tasks: string[] = []
    const office = async (title: string) => void tasks.push(title)
    const over = withLink([invoiceRow({ priceCents: 5_100, render: lines(51) })], { office })
    expect(await ask(over, link())).toEqual(NOT_FOUND)
    expect(tasks).toEqual([`This invoice has too many lines to pay on the website. Link …${TOKEN.slice(-6)}.`])
    expect(tasks[0]).not.toContain(TOKEN)
    expect(over.stripe.calls).toEqual([])
    const fine = withLink([invoiceRow({ priceCents: 5_000, render: lines(50) })], { office })
    expect((await ask(fine, link())).status).toBe(200)
    expect(tasks).toHaveLength(1)
  })

  test('the office not answering changes nothing: still the 404', async () => {
    const { ask } = setup()
    const deps = withLink([invoiceRow({ priceCents: 5_100, render: lines(51) })], { office: async () => { throw stripeFailure() } })
    expect(await ask(deps, link())).toEqual(NOT_FOUND)
    expectCleanLogs(deps)
  })
})

describe('the price notice on the address path', () => {
  const address = async (shipping: ReturnType<typeof setup>['shipping'], deps: FakeDeps, checkoutId: string) =>
    shipping({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', checkoutId, body: { name: CUSTOMER.name, address: { line1: CUSTOMER.line1, city: CUSTOMER.city, state: 'TX', postal_code: CUSTOMER.postal_code, country: 'US' } } }, deps)

  test('the price moves, the shipping call answers expired and ends the checkout, and the start that follows with that id says the price moved', async () => {
    const { ask, shipping } = setup()
    const deps = withLink([shelfRow({ shippingCents: 5_000 })])
    const first = body(await ask(deps, link()))
    deps.labs.set([shelfRow({ shippingCents: 5_000, priceCents: 130_000 })])
    expect(await address(shipping, deps, first.checkoutId)).toEqual({ status: 409, body: { problem: 'expired' } })
    expect(deps.db.held.get(first.checkoutId)?.status).toBe('expired')
    const next = body(await ask(deps, link({ checkoutId: first.checkoutId })))
    expect(next.checkoutId).not.toBe(first.checkoutId)
    expect(next.subtotalCents).toBe(130_000)
    expect(next.changes).toEqual([{ variantId: null, reason: 'price' }])
    // and once it is said, asking again with the new checkout says nothing more
    expect(body(await ask(deps, link({ checkoutId: next.checkoutId }))).changes).toEqual([])
  })

  test('an ended checkout of the same price says nothing (a session that ran out, the clock)', async () => {
    const { ask } = setup()
    const deps = withLink()
    const first = body(await ask(deps, link()))
    deps.at.now = new Date(deps.at.now.getTime() + CHECKOUT_SECONDS * 1000)
    const next = body(await ask(deps, link({ checkoutId: first.checkoutId })))
    expect(next.checkoutId).not.toBe(first.checkoutId)
    expect(next.changes).toEqual([])
  })

  test('a checkoutId of another link, another option, a cart or none that exists learns nothing: no changes, and the row is not touched', async () => {
    const { ask } = setup()
    const other = shelfRow({ token: 'ZyXwVuTsRqPoNmLkJiHgFe', priceCents: 50_000 })
    const deps = withLink([shelfRow({ optionNumber: 1, priceCents: 120_000 }), shelfRow({ optionNumber: 2, priceCents: 90_000 })])
    deps.labs.set([other])
    const theirs = body(await ask(deps, { source: { kind: 'link', token: other.token, option: 1 }, delivery: 'ship' }))
    const option2 = body(await ask(deps, link({}, 2)))
    const cart = body(await ask(deps, { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' }))
    // end each, so none is "open and reused": the only thing left to learn from is the row's price
    for (const id of [theirs.checkoutId, option2.checkoutId, cart.checkoutId]) deps.db.touch(id, { status: 'expired' })
    deps.labs.set([shelfRow({ optionNumber: 1, priceCents: 120_000 }), shelfRow({ optionNumber: 2, priceCents: 90_000 })])
    for (const named of [theirs.checkoutId, cart.checkoutId, '99999999-9999-4999-8999-999999999999']) {
      expect(body(await ask(deps, link({ checkoutId: named }, 1))).changes, named).toEqual([])
    }
    // another option of this link: nothing either, whatever it cost
    expect(body(await ask(deps, link({ checkoutId: option2.checkoutId }, 1))).changes).toEqual([])
  })
})

describe('discount codes', () => {
  test("a link's session never takes one, a shelf's or an invoice's: the key is not sent, and the stand-in refuses a code as Stripe does", async () => {
    const { ask } = setup()
    for (const rows of [[shelfRow()], [invoiceRow()]]) {
      const deps = withLink(rows)
      const started = await ask(deps, link(rows[0].variant === 'materials' ? { delivery: 'pickup' } : {}))
      expect(started.status).toBe(200)
      const [made] = deps.stripe.of('create')
      expect(made.request).not.toHaveProperty('allow_promotion_codes')
      expect(made.request).not.toHaveProperty('discounts')
      expect(() => deps.stripe.applyCode(made.id)).toThrow('does not take promotion codes')
    }
  })
})
