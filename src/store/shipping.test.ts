// @vitest-environment node
import { RatesUnknown } from '@/shipping/rates'
import { TEST_FLAT_RATE_LABEL, testFlatRateSource } from '@/shipping/testFlatRate'
import { CHECKOUT_SECONDS } from './checkout'
import { createTurns, storeLimits } from './checkoutCore'
import { CUSTOMER, SECRET, expectCleanLogs, fakeDeps, type FakeDeps } from './checkoutFakes'
import { linesHash } from './linesHash'
import { US_STATES, checkAddress, createShippingHandler, type ShippingInput } from './shipping'
import { createStartHandler } from './start'

const BEARER = `Bearer ${SECRET}`
const GOOD = { name: CUSTOMER.name, phone: CUSTOMER.phone, address: { line1: CUSTOMER.line1, line2: CUSTOMER.line2, city: CUSTOMER.city, state: CUSTOMER.state, postal_code: CUSTOMER.postal_code, country: 'US' } }
const SHIP_TO = { name: CUSTOMER.name, phone: CUSTOMER.phone, address: { line1: CUSTOMER.line1, line2: CUSTOMER.line2, city: CUSTOMER.city, state: 'TX', postal_code: CUSTOMER.postal_code, country: 'US' } }
const withAddress = (over: Record<string, unknown>) => ({ ...GOOD, address: { ...GOOD.address, ...over } })

type Offered = { options: { id: string; kind: string; label: string; amountCents: number }[]; selectedId?: string; totals?: Record<string, number>; problem?: string; clientSecret?: string }

/** A started checkout (a delivery unless told), and the shipping call against it. */
async function begun(delivery: 'ship' | 'pickup' = 'ship', tax = true) {
  const limits = storeLimits()
  const turns = createTurns()
  const start = createStartHandler(limits, turns)
  const shipping = createShippingHandler(limits, turns)
  const deps = fakeDeps()
  deps.tax.tax = tax
  const first = (await start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body: { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery } }, deps)).body as { checkoutId: string; clientSecret: string; statusToken: string }
  deps.db.calls.length = 0
  deps.stripe.calls.length = 0
  const id = first.checkoutId
  const ask = (body: unknown = GOOD, over: Partial<ShippingInput> = {}, using: FakeDeps = deps) => shipping({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', checkoutId: id, body, ...over }, using)
  return { deps, first, id, ask, row: () => deps.db.held.get(id)!, session: () => deps.stripe.sessions.get(deps.db.held.get(id)!.sessionId!)! }
}

describe('the address check', () => {
  test('a whole address passes: trimmed, the state in capitals, a 9 digit ZIP as 12345-6789, no line 2 when blank', () => {
    expect(checkAddress(GOOD)).toEqual({ ok: true, shipTo: SHIP_TO })
    expect(checkAddress({ name: '  A B ', address: { line1: ' 1 Main ', line2: '  ', city: ' Austin ', state: ' tx ', postal_code: ' 787011234 ' } })).toEqual({
      ok: true,
      shipTo: { name: 'A B', address: { line1: '1 Main', city: 'Austin', state: 'TX', postal_code: '78701-1234', country: 'US' } },
    })
    expect(checkAddress(withAddress({ postal_code: '78701-1234' }))).toMatchObject({ ok: true, shipTo: { address: { postal_code: '78701-1234' } } })
  })

  test('every field that is missing or wrong is named, as the request names it', () => {
    const wrong: [string, unknown][] = [
      ['name', { ...GOOD, name: '' }], ['name', { ...GOOD, name: '   ' }], ['name', { ...GOOD, name: 7 }], ['name', { ...GOOD, name: 'x'.repeat(201) }], ['name', { address: GOOD.address }],
      ['phone', { ...GOOD, phone: 'call me' }], ['phone', { ...GOOD, phone: '12345' }], ['phone', { ...GOOD, phone: 5125550100 }],
      ['line1', withAddress({ line1: '' })], ['line1', withAddress({ line1: undefined })], ['line1', withAddress({ line1: 'x'.repeat(201) })],
      ['line2', withAddress({ line2: 'x'.repeat(201) })], ['line2', withAddress({ line2: 4 })],
      ['city', withAddress({ city: '' })], ['city', withAddress({ city: null })],
      ['state', withAddress({ state: 'Texas' })], ['state', withAddress({ state: 'ZZ' })], ['state', withAddress({ state: 'PR' })], ['state', withAddress({ state: '' })], ['state', withAddress({ state: undefined })],
      ['postal_code', withAddress({ postal_code: '7870' })], ['postal_code', withAddress({ postal_code: '787011' })], ['postal_code', withAddress({ postal_code: 'ABCDE' })], ['postal_code', withAddress({ postal_code: 78701 })],
      ['postal_code', withAddress({ postal_code: '78701-12345' })], ['postal_code', withAddress({ postal_code: undefined })],
      ['country', withAddress({ country: 'CA' })], ['country', withAddress({ country: 'us' })], ['country', withAddress({ country: null })],
    ]
    for (const [field, body] of wrong) expect(checkAddress(body), `${field}: ${JSON.stringify(body).slice(0, 80)}`).toEqual({ ok: false, fields: [field] })
  })

  test('several wrong at once are all named; a body that is no address names every required field', () => {
    expect(checkAddress({ name: '', address: { line1: '1 Main', city: '', state: 'TX', postal_code: 'nope' } })).toEqual({ ok: false, fields: ['name', 'city', 'postal_code'] })
    for (const body of [null, 'text', [], {}, { address: 'somewhere' }]) expect(checkAddress(body)).toEqual({ ok: false, fields: ['name', 'line1', 'city', 'state', 'postal_code'] })
  })

  test('a control or zero-width character in any field is refused as that field; spaces are trimmed and collapsed', () => {
    for (const bad of ['Ann\nLee', 'Ann\tLee', 'Ann\u0000Lee', 'Ann\u200BLee', 'Ann\u200DLee', '\uFEFFAnn', 'Ann\u2060Lee', 'Ann\u0085Lee']) {
      expect(checkAddress({ ...GOOD, name: bad }), JSON.stringify(bad)).toEqual({ ok: false, fields: ['name'] })
      expect(checkAddress(withAddress({ line1: bad })), JSON.stringify(bad)).toEqual({ ok: false, fields: ['line1'] })
      expect(checkAddress(withAddress({ line2: bad })), JSON.stringify(bad)).toEqual({ ok: false, fields: ['line2'] })
      expect(checkAddress(withAddress({ city: bad })), JSON.stringify(bad)).toEqual({ ok: false, fields: ['city'] })
    }
    expect(checkAddress({ ...GOOD, phone: '512-555\n0100' })).toEqual({ ok: false, fields: ['phone'] })
    expect(checkAddress({ name: '  Ann   Lee ', address: { line1: ' 12   Main \u00A0 St ', city: 'Salt   Lake  City', state: 'UT', postal_code: '84101' } })).toEqual({
      ok: true,
      shipTo: { name: 'Ann Lee', address: { line1: '12 Main St', city: 'Salt Lake City', state: 'UT', postal_code: '84101', country: 'US' } },
    })
  })

  test('the owner\'s ruling: the 50 states and DC only, so territories and military codes are refused as the state', () => {
    for (const state of ['PR', 'GU', 'VI', 'AS', 'MP', 'AA', 'AE', 'AP']) expect(checkAddress(withAddress({ state })), state).toEqual({ ok: false, fields: ['state'] })
  })

  test('the states are the 50 and the District of Columbia', () => {
    expect(US_STATES.size).toBe(51)
    for (const state of ['TX', 'CA', 'NY', 'DC', 'AK', 'HI']) expect(US_STATES.has(state)).toBe(true)
    for (const not of ['PR', 'GU', 'VI', 'AA', 'XX']) expect(US_STATES.has(not)).toBe(false)
  })
})

describe('the secret and the limits', () => {
  test('401 without the secret, and for everyone while it is unset; nothing is read', async () => {
    const { ask, deps, id } = await begun()
    for (const authorization of [null, 'Bearer wrong', SECRET, 'Bearer ']) expect(await ask(GOOD, { authorization })).toEqual({ status: 401, body: { problem: 'unauthorized' } })
    for (const secret of [undefined, '']) {
      const unset = fakeDeps({ secret })
      for (const authorization of [null, 'Bearer ', BEARER]) expect((await ask(GOOD, { authorization, checkoutId: id }, unset)).status).toBe(401)
    }
    expect(deps.db.calls).toEqual([])
    expect(deps.stripe.calls).toEqual([])
  })

  test('the body is read only after the secret matched and the limits allowed', async () => {
    const { ask } = await begun()
    let reads = 0
    const readBody = async () => { reads += 1; return GOOD }
    expect((await ask(undefined, { authorization: 'Bearer wrong', readBody })).status).toBe(401)
    expect((await ask(undefined, { authorization: null, readBody })).status).toBe(401)
    expect(reads).toBe(0)
    expect((await ask(undefined, { readBody })).status).toBe(200)
    expect(reads).toBe(1)
  })

  test('limited per checkout: the 13th call in a minute for one checkout is 429, from whatever address; another checkout is not held up', async () => {
    const { ask, deps } = await begun()
    for (let n = 0; n < 12; n++) expect((await ask({ bad: true }, { clientIp: `203.0.113.${n}` })).status).toBe(422)
    expect(await ask(GOOD, { clientIp: '203.0.113.99' })).toEqual({ status: 429, body: { problem: 'retry' }, headers: { 'Retry-After': '60' } })
    expect(deps.stripe.calls).toEqual([])
    expect((await ask({ bad: true }, { checkoutId: '99999999-9999-4999-8999-999999999999', clientIp: '203.0.113.99' })).status).toBe(422)
    deps.at.now = new Date(deps.at.now.getTime() + 61_000)
    expect((await ask(GOOD)).status).toBe(200)
  })

  test('limited per customer address too: 30 a minute across checkouts', async () => {
    const { ask } = await begun()
    const other = (n: number) => `99999999-9999-4999-8999-${String(n).padStart(12, '0')}`
    for (let n = 0; n < 30; n++) expect((await ask({ bad: true }, { checkoutId: other(n) })).status).toBe(422)
    expect((await ask(GOOD, { checkoutId: other(31) })).status).toBe(429)
    expect((await ask({ bad: true }, { checkoutId: other(32), clientIp: '203.0.113.8' })).status).toBe(422)
  })
})

describe('what it refuses', () => {
  test('422 address with the fields, before anything is read or asked', async () => {
    const { ask, deps } = await begun()
    expect(await ask(withAddress({ state: 'Texas', postal_code: '1' }))).toEqual({ status: 422, body: { problem: 'address', fields: ['state', 'postal_code'] } })
    expect(await ask({ ...GOOD, name: '' })).toEqual({ status: 422, body: { problem: 'address', fields: ['name'] } })
    expect(deps.db.calls).toEqual([])
    expect(deps.stripe.calls).toEqual([])
  })

  test('a pickup checkout: 409 pickup, nothing asked of Stripe', async () => {
    const { ask, deps, row } = await begun('pickup')
    expect(await ask()).toEqual({ status: 409, body: { problem: 'pickup' } })
    expect(deps.stripe.calls).toEqual([])
    expect(row().shipTo).toBeNull()
  })

  test('409 expired: no such checkout, not an id, an ended row, or past its four hours', async () => {
    const { ask, deps, id } = await begun()
    expect(await ask(GOOD, { checkoutId: '99999999-9999-4999-8999-999999999999' })).toEqual({ status: 409, body: { problem: 'expired' } })
    deps.db.calls.length = 0
    expect(await ask(GOOD, { checkoutId: "x' or 1=1 --" })).toEqual({ status: 409, body: { problem: 'expired' } })
    expect(deps.db.calls).toEqual([])
    deps.at.now = new Date(deps.at.now.getTime() + CHECKOUT_SECONDS * 1000)
    expect(await ask()).toEqual({ status: 409, body: { problem: 'expired' } })
    deps.at.now = new Date(deps.at.now.getTime() - CHECKOUT_SECONDS * 1000)
    deps.db.touch(id, { status: 'expired' })
    expect(await ask()).toEqual({ status: 409, body: { problem: 'expired' } })
    expect(deps.stripe.calls).toEqual([])
  })

  test('409 closed for a completed checkout, with no token in it', async () => {
    const { ask, deps, id } = await begun()
    deps.db.touch(id, { status: 'completed' })
    expect(await ask()).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(deps.stripe.calls).toEqual([])
  })

  test('Stripe says the session is not open: 409 expired (the row is ended), or closed when it is paid', async () => {
    const expired = await begun()
    expired.session().status = 'expired'
    expect(await expired.ask()).toEqual({ status: 409, body: { problem: 'expired' } })
    expect(expired.row()).toMatchObject({ status: 'expired', offers: null })

    const gone = await begun()
    gone.deps.stripe.sessions.delete(gone.row().sessionId!)
    expect(await gone.ask()).toEqual({ status: 409, body: { problem: 'expired' } })

    const paid = await begun()
    paid.session().status = 'complete'
    expect(await paid.ask()).toEqual({ status: 409, body: { problem: 'closed' } })
    // the address claimed for the update that never applied is taken back: the row names what was paid on
    expect(paid.row()).toMatchObject({ status: 'open', shipTo: null, offers: null })
    for (const each of [expired, gone, paid]) expectCleanLogs(each.deps)
  })

  test('paid while a second address is being written: closed, and the row names the address that was paid on', async () => {
    const { ask, deps, row, session } = await begun()
    await ask()
    const before = structuredClone(row().offers)
    session().status = 'complete'
    expect(await ask(withAddress({ line1: '2 Other Rd' }))).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(row()).toMatchObject({ shipTo: SHIP_TO, offers: before })
    expectCleanLogs(deps)
  })

  test('no Stripe: 503 retry', async () => {
    const { ask, id } = await begun()
    const off = fakeDeps({ payments: null })
    expect(await ask(GOOD, { checkoutId: id }, off)).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(off.logs).toHaveLength(1)
  })
})

describe('offers', () => {
  test('ONE update carries the address and the options together; the answer is Stripe\'s rate ids in order and Stripe\'s totals; all of it is stored', async () => {
    const { ask, deps, row } = await begun()
    const quoted: unknown[] = []
    deps.quote.rates = {
      quote: async (lines, address) => {
        quoted.push([lines, address])
        // out of order on purpose: local delivery goes first, then by price
        return [{ kind: 'carrier', label: 'Air', amountCents: 14_800, minDays: 1, maxDays: 2 }, { kind: 'carrier', label: 'Ground', amountCents: 6_200, handlingCents: 0 }, { kind: 'local_delivery', label: 'Local delivery', amountCents: 9_000 }]
      },
    }
    const answer = await ask()
    expect(answer.status).toBe(200)

    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'update'])
    const [{ update }] = deps.stripe.of('update')
    expect(update).toEqual({
      collected_information: { shipping_details: { name: CUSTOMER.name, address: { line1: CUSTOMER.line1, line2: CUSTOMER.line2, city: CUSTOMER.city, state: 'TX', postal_code: CUSTOMER.postal_code, country: 'US' } } },
      shipping_options: [
        { shipping_rate_data: { type: 'fixed_amount', display_name: 'Local delivery', fixed_amount: { amount: 9_000, currency: 'usd' }, tax_behavior: 'exclusive', tax_code: 'txcd_92010000' } },
        // a carrier's price that says it holds no handling is the carrier's charge at cost: Stripe's Shipping code, exempt in California
        { shipping_rate_data: { type: 'fixed_amount', display_name: 'Ground', fixed_amount: { amount: 6_200, currency: 'usd' }, tax_behavior: 'exclusive', tax_code: 'txcd_92010001' } },
        // one that does not say stays taxed
        { shipping_rate_data: { type: 'fixed_amount', display_name: 'Air', fixed_amount: { amount: 14_800, currency: 'usd' }, tax_behavior: 'exclusive', tax_code: 'txcd_92010000', delivery_estimate: { minimum: { unit: 'business_day', value: 1 }, maximum: { unit: 'business_day', value: 2 } } } },
      ],
    })
    // the phone is ours to keep, never Stripe's to hold on the session
    expect(JSON.stringify(update)).not.toContain(CUSTOMER.phone)
    // what an offer says of its handling is read for the tax code and goes nowhere: not to Stripe, not to the browser
    expect(JSON.stringify(update)).not.toContain('handling')
    expect(JSON.stringify(answer.body)).not.toContain('handling')
    // quoted for the frozen lines and the checked address
    expect(quoted).toEqual([[[{ variantId: 'v-oak', productId: 'p1', quantity: 1, unitCents: 20_000 }], SHIP_TO.address]])

    const offered = answer.body as Offered
    expect(offered.options.map((offer) => [offer.kind, offer.label, offer.amountCents])).toEqual([['local_delivery', 'Local delivery', 9_000], ['carrier', 'Ground', 6_200], ['carrier', 'Air', 14_800]])
    const ids = offered.options.map((offer) => offer.id)
    expect(new Set(ids).size).toBe(3)
    for (const rate of ids) expect(rate).toMatch(/^shr_/)
    expect(offered.selectedId).toBe(ids[0])
    // Stripe's numbers: the fake's tax is in them, which no sum of ours would hold
    expect(offered.totals).toEqual({ subtotalCents: 20_000, discountCents: 0, shippingCents: 9_000, taxCents: 2_900, totalCents: 31_900 })
    expect(Object.keys(offered).sort()).toEqual(['options', 'selectedId', 'totals'])

    expect(row()).toMatchObject({ shipTo: SHIP_TO, offers: { options: offered.options, selectedId: ids[0], totals: offered.totals }, contact: { name: CUSTOMER.name, phone: CUSTOMER.phone }, status: 'open' })
    // the row's marker moved before Stripe was asked, and the answer was stored after
    expect(deps.db.calls.map((call) => [call.op, call.took])).toEqual([['read', undefined], ['change', true], ['change', true]])
    // the claim says an address is in flight and its offers are not known yet
    expect(deps.db.calls[1].change).toEqual({ shipTo: SHIP_TO, offers: null })
    expect(deps.logs).toEqual([])
  })

  test('a carrier offer is stored with its carrier and service, and answered without them: an option has exactly these keys', async () => {
    const { ask, deps, row } = await begun()
    deps.quote.rates = {
      quote: async () => [
        { kind: 'carrier', label: 'UPS Ground', amountCents: 6_200, minDays: 3, maxDays: 3, carrier: 'UPS', serviceToken: 'ups_ground' },
        { kind: 'freight', label: 'Freight delivery', amountCents: 9_000 },
      ],
    }
    const answer = await ask()
    const offered = answer.body as Offered
    expect(offered.options).toHaveLength(2)
    expect(Object.keys(offered.options[0]).sort()).toEqual(['amountCents', 'id', 'kind', 'label', 'maxDays', 'minDays'])
    expect(Object.keys(offered.options[1]).sort()).toEqual(['amountCents', 'id', 'kind', 'label'])
    expect(JSON.stringify(answer.body)).not.toMatch(/ups_ground|"carrier":|serviceToken/)
    // the row keeps them for the label task, with the Stripe id of this update
    expect(row().offers!.options[0]).toMatchObject({ id: offered.options[0].id, carrier: 'UPS', serviceToken: 'ups_ground' })
    expect(row().offers!.options[1]).not.toHaveProperty('carrier')
  })

  test('a rate source that is too slow is "try again" (never no_rates, never address, never a 500): told to stop, given up on, logged once by its class only', async () => {
    const { ask, deps, id, row } = await begun()
    deps.rateBudgetMs = 20
    let signal: AbortSignal | undefined
    deps.quote.rates = { quote: async (_lines, _address, given) => { signal = given; await new Promise((resolve) => setTimeout(resolve, 300)); return [{ kind: 'carrier', label: 'Late', amountCents: 100 }] } }
    const started = Date.now()
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(Date.now() - started).toBeLessThan(250)
    expect(signal?.aborted).toBe(true)
    expect(deps.logs).toEqual([`Store checkout …${id.slice(-6)}: the rates could not be read: RateSourceTimeout`])
    expect(deps.stripe.of('update')).toEqual([])
    expect(row()).toMatchObject({ shipTo: null, offers: null })
    expectCleanLogs(deps)
  })

  test('the rate source is told how much of the call\'s time is left, so it can tell whether a second try fits', async () => {
    const { ask, deps } = await begun()
    deps.rateBudgetMs = 500
    const left: number[] = []
    deps.quote.rates = { quote: async (_lines, _address, _signal, budget) => { left.push(budget!.leftMs()); await new Promise((resolve) => setTimeout(resolve, 40)); left.push(budget!.leftMs()); return [{ kind: 'carrier', label: 'Quick', amountCents: 100 }] } }
    expect(((await ask()).body as Offered).options).toHaveLength(1)
    expect(left[0]).toBeLessThanOrEqual(500)
    expect(left[0]).toBeGreaterThan(400)
    expect(left[1]).toBeLessThan(left[0] - 20)
  })

  test('a rate source that is slow and then fails does not leave an unhandled rejection; a fast one is untouched by the budget', async () => {
    const { ask, deps } = await begun()
    deps.rateBudgetMs = 20
    deps.quote.rates = { quote: async () => { await new Promise((resolve) => setTimeout(resolve, 60)); throw new Error('carrier down') } }
    expect((await ask()).body).toEqual({ problem: 'retry' })
    await new Promise((resolve) => setTimeout(resolve, 80))
    deps.quote.rates = { quote: async () => [{ kind: 'carrier', label: 'Quick', amountCents: 100 }] }
    expect(((await ask()).body as Offered).options).toHaveLength(1)
  })

  test('the selected id is the one Stripe names, not assumed to be the first; none named means null, answered and stored', async () => {
    const second = await begun()
    second.deps.stripe.select = 'second'
    const picked = (await second.ask()).body as Offered
    expect(picked.selectedId).toBe(picked.options[1].id)
    expect(second.row().offers!.selectedId).toBe(picked.options[1].id)

    const none = await begun()
    none.deps.stripe.select = 'none'
    const unpicked = (await none.ask()).body as Offered
    expect(unpicked.selectedId).toBeNull()
    expect(none.row().offers!.selectedId).toBeNull()
  })

  test('the tax switch off: no tax code and no tax behaviour on the options', async () => {
    const { ask, deps } = await begun('ship', false)
    await ask()
    const [{ update }] = deps.stripe.of('update')
    expect('shipping_options' in update && update.shipping_options[0]).toEqual({ shipping_rate_data: { type: 'fixed_amount', display_name: 'Ground', fixed_amount: { amount: 6_200, currency: 'usd' }, delivery_estimate: { minimum: { unit: 'business_day', value: 3 }, maximum: { unit: 'business_day', value: 5 } } } })
  })

  test('the tax switch changed since the session was made: 409 expired, nothing is written, and the start call then replaces the session', async () => {
    for (const [made, now] of [[true, false], [false, true]] as const) {
      const { ask, deps, first, id, row } = await begun('ship', made)
      deps.tax.tax = now
      const before = structuredClone(row())
      expect(await ask()).toEqual({ status: 409, body: { problem: 'expired' } })
      expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
      expect(row()).toEqual(before)
      // the page starts again through the start call: a new session, the new switch
      const start = createStartHandler(storeLimits(), createTurns())
      const again = (await start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body: { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship', checkoutId: id } }, deps)).body as { clientSecret: string }
      expect(again.clientSecret).not.toBe(first.clientSecret)
      expect((await ask()).status).toBe(200)
    }
  })

  test('the session holds other lines of the SAME price than the row (only their hash differs): 409 expired, nothing written; with no hash at all it is judged by the subtotal, as before', async () => {
    const { ask, deps, row, session } = await begun()
    expect(session().linesHash).toBe(linesHash(row().lines))
    // Another cart at the row's own subtotal, as far as Stripe's amounts say
    session().linesHash = 'a'.repeat(64)
    const before = structuredClone(row())
    expect(await ask()).toEqual({ status: 409, body: { problem: 'expired' } })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    expect(row()).toEqual(before)
    // A session made before the hash was written: the address is taken
    session().linesHash = null
    expect((await ask()).status).toBe(200)
  })

  test('the session holds other lines than the row (an applied, unanswered line update): 409 expired, nothing written, and the start call repairs it', async () => {
    const { ask, deps, first, id, row, session } = await begun()
    const start = createStartHandler(storeLimits(), createTurns())
    const cartOf = (quantity: number) => ({ source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity }] }, delivery: 'ship', checkoutId: id })
    const callStart = (quantity: number) => start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body: cartOf(quantity) }, deps)
    deps.stripe.failNext = 'update-after'
    expect((await callStart(2)).status).toBe(503)
    expect(session().lines).toEqual([{ amount: 20_000, quantity: 2 }])
    const before = structuredClone(row())
    deps.stripe.calls.length = 0
    expect(await ask()).toEqual({ status: 409, body: { problem: 'expired' } })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    expect(row()).toEqual(before)
    expect((await callStart(1)).status).toBe(200)
    expect(session().lines).toEqual([{ amount: 20_000, quantity: 1 }])
    expect(row().sessionId).toBe(before.sessionId)
    expect(first.clientSecret).toBeTruthy()
    expect((await ask()).status).toBe(200)
  })

  test('the session is over when the call reads it: expired (the row is ended), or closed when paid; nothing is written to Stripe', async () => {
    const expired = await begun()
    expired.session().status = 'expired'
    expect(await expired.ask()).toEqual({ status: 409, body: { problem: 'expired' } })
    expect(expired.row().status).toBe('expired')
    expect(expired.deps.stripe.of('update')).toEqual([])
    const paid = await begun()
    paid.session().status = 'complete'
    expect(await paid.ask()).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(paid.row().status).toBe('open')
    expect(paid.deps.stripe.of('update')).toEqual([])
  })

  test('the read of the session fails: 503, and nothing is claimed or written', async () => {
    const { ask, deps, row } = await begun()
    const before = structuredClone(row())
    deps.stripe.failNext = 'read'
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(row()).toEqual(before)
    expectCleanLogs(deps)
  })

  test('more than five offers: the five that are sent are local delivery, then the cheapest', async () => {
    const { ask, deps } = await begun()
    deps.quote.rates = { quote: async () => [...[900, 300, 700, 100, 500, 800, 200].map((amountCents) => ({ kind: 'carrier' as const, label: `Rate ${amountCents}`, amountCents })), { kind: 'local_delivery' as const, label: 'Local delivery', amountCents: 5_000 }] }
    const offered = (await ask()).body as Offered
    expect(offered.options.map((offer) => offer.amountCents)).toEqual([5_000, 100, 200, 300, 500])
    const [{ update }] = deps.stripe.of('update')
    expect('shipping_options' in update && update.shipping_options).toHaveLength(5)
  })

  test('a second address: one update again, with new rate ids, and the stored address and offers are the new ones', async () => {
    const { ask, deps, row } = await begun()
    const first = (await ask()).body as Offered
    const second = (await ask(withAddress({ line1: '2 Other Rd', line2: '', state: 'ca', postal_code: '90012' }))).body as Offered
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read', 'update', 'read', 'update'])
    expect(second.options.map((offer) => offer.id)).not.toEqual(first.options.map((offer) => offer.id))
    expect(row().shipTo).toEqual({ name: CUSTOMER.name, phone: CUSTOMER.phone, address: { line1: '2 Other Rd', city: CUSTOMER.city, state: 'CA', postal_code: '90012', country: 'US' } })
    expect(row().offers).toMatchObject({ options: second.options, selectedId: second.options[0].id })
  })

  test('our code never sends an address alone: every update in every path here that carries an address carries an offer', async () => {
    const seen = []
    for (const quote of [async () => 'no_rates' as const, async () => [], async () => { throw new Error('carrier down') }, async () => [{ kind: 'carrier' as const, label: '', amountCents: 5 }], async () => [{ kind: 'carrier' as const, label: 'Ground', amountCents: 6_200 }]]) {
      const { ask, deps } = await begun()
      await ask()
      deps.quote.rates = { quote }
      await ask(withAddress({ line1: '2 Other Rd' }))
      seen.push(...deps.stripe.of('update'), ...deps.stripe.of('create'))
    }
    const updates = seen.filter((call) => call.op === 'update')
    expect(updates.length).toBeGreaterThanOrEqual(6)
    for (const { update } of updates) {
      expect('collected_information' in update).toBe(true)
      expect('shipping_options' in update && update.shipping_options.length).toBeGreaterThanOrEqual(1)
    }
    // and no session is ever made holding an address
    for (const call of seen) if (call.op === 'create') expect(JSON.stringify(call.request)).not.toContain('collected_information')
  })
})

describe('no rates', () => {
  const none = [['the source says so', async () => 'no_rates' as const], ['the source has none', async () => []], ['the source fails', async () => { throw new Error(`carrier down for ${CUSTOMER.line1}`) }], ['the source answers what Stripe could not take', async () => [{ kind: 'carrier' as const, label: 'Bad', amountCents: -5 }]]] as const

  test.each(none)('a checkout that never had an address (%s): the session is left alone, nothing is stored', async (_name, quote) => {
    const { ask, deps, row } = await begun()
    const before = structuredClone(row())
    deps.quote.rates = { quote }
    expect(await ask()).toEqual({ status: 200, body: { options: [], problem: 'no_rates' } })
    expect(deps.stripe.calls).toEqual([])
    expect(row()).toEqual(before)
    expect(deps.stripe.open()).toEqual([before.sessionId])
    expectCleanLogs(deps)
  })

  test.each(none)('a checkout that had an address (%s): its session is expired and replaced on the same row, the address and offers cleared, a new client secret answered', async (_name, quote) => {
    const { ask, deps, row, first, id } = await begun()
    await ask()
    const old = row().sessionId!
    deps.stripe.calls.length = 0
    deps.quote.rates = { quote }
    const answer = await ask(withAddress({ line1: '2 Other Rd' }))
    expect(answer.status).toBe(200)
    const offered = answer.body as Offered
    expect(Object.keys(offered).sort()).toEqual(['clientSecret', 'options', 'problem'])
    expect(offered).toMatchObject({ options: [], problem: 'no_rates' })
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['expire', 'create'])
    expect(deps.stripe.of('expire')[0].id).toBe(old)
    const created = deps.stripe.of('create')[0]
    expect(offered.clientSecret).toBe(deps.stripe.sessions.get(created.id)!.clientSecret)
    expect(offered.clientSecret).not.toBe(first.clientSecret)
    // the same shape, the same order and checkout, no address and no option on it
    expect(created.request).toMatchObject({ ui_mode: 'elements', permissions: { update_shipping_details: 'server_only' }, metadata: { checkout_id: id, order_id: deps.minted[0].orderId } })
    expect(created.request).not.toHaveProperty('shipping_options')
    expect(row()).toMatchObject({ id, sessionId: created.id, shipTo: null, offers: null, delivery: 'ship', status: 'open' })
    expect(row().lines).toHaveLength(1)
    expect(deps.stripe.open()).toEqual([created.id])
    expectCleanLogs(deps)
  })

  test('paid while the old session was being replaced: closed, and the row keeps the address that was paid to', async () => {
    const { ask, deps, row, session } = await begun()
    await ask()
    const before = structuredClone(row())
    session().status = 'complete'
    deps.quote.rates = { quote: async () => 'no_rates' }
    expect(await ask(withAddress({ line1: '2 Other Rd' }))).toEqual({ status: 409, body: { problem: 'closed' } })
    expect({ ...row(), marker: '' }).toEqual({ ...before, marker: '' })
    expect(deps.stripe.of('create')).toEqual([])
  })
})

// "No rates" says this address cannot be priced: the page tells the customer so, and a session that held another
// address is ended. A carrier that could not say (busy, slow, not reached: RatesUnknown, or the call's own time
// spent) says nothing of the address. Met on the live site 2026-12-22: UPS answered "too many requests" to the
// second address typed on a checkout, the session was ended under the customer, and the page said the address
// could not be priced. So it is "try again": nothing is written, nothing is ended, and the page asks again itself.
describe('rates that are not known', () => {
  const slow = async () => { await new Promise((resolve) => setTimeout(resolve, 300)); return [{ kind: 'carrier' as const, label: 'Late', amountCents: 100 }] }
  const unknown = [['the carrier could not say', async () => { throw new RatesUnknown() }, 8_000, 'RatesUnknown'], ['the source is too slow', slow, 20, 'RateSourceTimeout']] as const

  test.each(unknown)('a checkout that never had an address (%s): try again, the session left alone, nothing stored', async (_name, quote, budgetMs, named) => {
    const { ask, deps, id, row } = await begun()
    const before = structuredClone(row())
    deps.rateBudgetMs = budgetMs
    deps.quote.rates = { quote }
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.stripe.calls).toEqual([])
    expect(row()).toEqual(before)
    expect(deps.stripe.open()).toEqual([before.sessionId])
    expect(deps.logs).toEqual([`Store checkout …${id.slice(-6)}: the rates could not be read: ${named}`])
    expectCleanLogs(deps)
  })

  test.each(unknown)('a checkout that had an address (%s): try again, and its session is NOT ended: the row keeps the address and the offers it had, and the same client secret still pays', async (_name, quote, budgetMs) => {
    const { ask, deps, row, session } = await begun()
    const priced = (await ask()).body as Offered
    const before = structuredClone(row())
    deps.stripe.calls.length = 0
    deps.rateBudgetMs = budgetMs
    deps.quote.rates = { quote }
    expect(await ask(withAddress({ line1: '2 Other Rd' }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.stripe.calls).toEqual([])
    expect(row()).toEqual(before)
    expect(row().shipTo).not.toBeNull()
    expect(row().offers!.options.map((offer) => offer.id)).toEqual(priced.options.map((offer) => offer.id))
    expect(session().status).toBe('open')
    expect(deps.stripe.open()).toEqual([before.sessionId])
    expectCleanLogs(deps)
  })

  test('asked again once the carrier answers: the new address is priced on the same session', async () => {
    const { ask, deps, row } = await begun()
    await ask()
    const held = row().sessionId
    const real = deps.quote.rates
    deps.quote.rates = { quote: async () => { throw new RatesUnknown() } }
    expect((await ask(withAddress({ line1: '2 Other Rd' }))).status).toBe(503)
    deps.quote.rates = real
    const again = await ask(withAddress({ line1: '2 Other Rd' }))
    expect(again.status).toBe(200)
    expect((again.body as Offered).options.length).toBeGreaterThan(0)
    expect(again.body).not.toHaveProperty('clientSecret')
    expect(row().sessionId).toBe(held)
    expect(row().shipTo).toMatchObject({ address: { line1: '2 Other Rd' } })
  })
})

describe('the test flat rate, behind the call', () => {
  test('set: one carrier offer, "Standard shipping (test)", at that price', async () => {
    const { ask, deps } = await begun()
    deps.quote.rates = testFlatRateSource({ STORE_TEST_FLAT_RATE_CENTS: '1500' })
    const offered = (await ask()).body as Offered
    expect(offered.options.map(({ kind, label, amountCents }) => ({ kind, label, amountCents }))).toEqual([{ kind: 'carrier', label: TEST_FLAT_RATE_LABEL, amountCents: 1_500 }])
    expect(offered.totals).toMatchObject({ shippingCents: 1_500 })
  })

  test.each([
    ['unset', {}],
    ['empty', { STORE_TEST_FLAT_RATE_CENTS: '' }],
    ['not a number', { STORE_TEST_FLAT_RATE_CENTS: 'free' }],
    ['in production, though set', { STORE_TEST_FLAT_RATE_CENTS: '1500', VERCEL_ENV: 'production', NODE_ENV: 'production' }],
  ])('%s: off, so no rates, and nothing is written to Stripe', async (_name, env) => {
    const { ask, deps } = await begun()
    deps.quote.rates = testFlatRateSource(env)
    expect(await ask()).toEqual({ status: 200, body: { options: [], problem: 'no_rates' } })
    expect(deps.stripe.calls).toEqual([])
  })
})

describe('what goes wrong', () => {
  test('two calls at once for one checkout take turns: both answered, and the stored offers are the ones Stripe holds last', async () => {
    const { ask, deps, row } = await begun()
    const [a, b] = await Promise.all([ask(), ask(withAddress({ line1: '2 Other Rd' }))])
    expect([a.status, b.status]).toEqual([200, 200])
    expect(deps.stripe.of('update')).toHaveLength(2)
    expect(row().shipTo?.address.line1).toBe('2 Other Rd')
    expect(row().offers?.options).toEqual((b.body as Offered).options)
  })

  test('the row is lost to another writer before Stripe is asked: 503, and nothing is written', async () => {
    const { ask, deps, row } = await begun()
    deps.db.loseChange = deps.db.changes + 1
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    // Stripe was only read (the session's fingerprint), never written
    expect(deps.stripe.calls.map((call) => call.op)).toEqual(['read'])
    expect(row()).toMatchObject({ shipTo: null, offers: null })
  })

  test('Stripe refuses the address itself: 422 address, the row names the address it held before, and a refusal of anything else stays retry', async () => {
    const { ask, deps, row } = await begun()
    const first = (await ask()).body as Offered
    const before = structuredClone(row())
    deps.stripe.refuseAddress = true
    expect(await ask(withAddress({ line1: '2 Other Rd' }))).toEqual({ status: 422, body: { problem: 'address', fields: ['address'] } })
    expect(row()).toMatchObject({ shipTo: before.shipTo, offers: before.offers, status: 'open' })
    expect(row().offers!.options).toEqual(first.options)
    expectCleanLogs(deps)
    // not the address: a Stripe failure of another kind is still a retry
    deps.stripe.refuseAddress = false
    deps.stripe.failNext = 'update'
    expect((await ask(withAddress({ line1: '3 Third Rd' }))).status).toBe(503)
  })

  test('Stripe fails: 503 retry, logged once with the checkout id and the error\'s type and code only', async () => {
    const { ask, deps, id, row } = await begun()
    deps.stripe.failNext = 'update'
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(deps.logs).toEqual([`Store checkout …${id.slice(-6)}: Stripe did not update session …${row().sessionId!.slice(-6)}: StripeAPIError (type api_error, code fake_code)`])
    expect(row()).toMatchObject({ shipTo: SHIP_TO, offers: null, status: 'open' })
    expectCleanLogs(deps)
    // the next try goes through
    expect((await ask()).status).toBe(200)
  })

  test('Stripe answers other rates than were sent: 503, and nothing is stored as an offer', async () => {
    const { ask, deps, row } = await begun()
    deps.stripe.dropRate = true
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(row()).toMatchObject({ shipTo: SHIP_TO, offers: null })
    expect(deps.logs).toHaveLength(1)
    expectCleanLogs(deps)
  })

  test('the answer is not stored (the row lost after Stripe answered): 503, and the next call writes address and offers again', async () => {
    const { ask, deps, row } = await begun()
    deps.db.loseChange = deps.db.changes + 2
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(row().offers).toBeNull()
    const offered = (await ask()).body as Offered
    expect(row().offers?.options).toEqual(offered.options)
  })

  // Stripe applied the update and the answer never came: the session holds the address and the offers, and the
  // row says so (an address, offers unknown) instead of saying nothing
  test('Stripe applies the update and the call fails: the row says an address is in flight, so a later no_rates replaces that session', async () => {
    const { ask, deps, row, session } = await begun()
    const first = row().sessionId!
    deps.stripe.failNext = 'update-after'
    expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(session().hasAddress).toBe(true)
    expect(row()).toMatchObject({ shipTo: SHIP_TO, offers: null })

    // Another address the rate source cannot price: the session that holds the address that went in is expired
    deps.quote.rates = { quote: async () => 'no_rates' }
    const answer = await ask(withAddress({ line1: '2 Other Rd' }))
    expect(answer.status).toBe(200)
    expect(answer.body).toMatchObject({ options: [], problem: 'no_rates', clientSecret: expect.any(String) })
    expect(deps.stripe.sessions.get(first)!.status).toBe('expired')
    expect(deps.stripe.open()).toEqual([row().sessionId])
    expect(row()).toMatchObject({ shipTo: null, offers: null })
    expectCleanLogs(deps)
  })

  test('the database fails: 503, and the log holds nothing of the error\'s text', async () => {
    for (const kind of ['read', 'change'] as const) {
      const { ask, deps } = await begun()
      deps.db.failNext = kind
      expect(await ask()).toEqual({ status: 503, body: { problem: 'retry' } })
      expect(deps.logs).toHaveLength(1)
      expect(deps.logs[0]).toMatch(/NeonDbError$/)
      expectCleanLogs(deps)
    }
  })

  test('a failed replacement after no rates: 503, never an answer that says there are no rates while the old address can still be paid on', async () => {
    const { ask, deps, row } = await begun()
    await ask()
    deps.quote.rates = { quote: async () => 'no_rates' }
    deps.stripe.failNext = 'expire'
    expect(await ask(withAddress({ line1: '2 Other Rd' }))).toEqual({ status: 503, body: { problem: 'retry' } })
    expect(row().shipTo).toMatchObject({ address: { line1: CUSTOMER.line1 } })
    expectCleanLogs(deps)
  })
})

describe('a discount code applied on the page', () => {
  test("a cart's session is made to take one, delivery and pickup alike", async () => {
    for (const delivery of ['ship', 'pickup'] as const) {
      const { session } = await begun(delivery)
      expect(session().request.allow_promotion_codes).toBe(true)
    }
  })

  test("the shipping answer's totals are Stripe's with the discount: the subtotal as it was, the discount, the tax on what is left, the total lower by it; stored as answered", async () => {
    const { deps, ask, row, session } = await begun()
    // The customer applies a code with Stripe.js: no call of this server carries it
    deps.stripe.applyCode(row().sessionId!, 10, 'promo_unit1')
    const answer = await ask()
    expect(answer.status).toBe(200)
    const offered = answer.body as Offered
    // 20,000 of lines, 10% off: 2,000; the first offer is 6,200; the fake's tax is 10% of what is left with shipping
    expect(offered.totals).toEqual({ subtotalCents: 20_000, discountCents: 2_000, shippingCents: 6_200, taxCents: 2_420, totalCents: 26_620 })
    expect(row().offers?.totals).toEqual(offered.totals)
    // Nothing this server sends names a discount: one update, the address and the offers
    expect(deps.stripe.of('update')).toHaveLength(1)
    expect(JSON.stringify(deps.stripe.of('update')[0].update)).not.toMatch(/discount|promotion/)
    // The row's own subtotal is the lines': the discount is Stripe's alone, never frozen into the checkout
    expect(row().subtotalCents).toBe(20_000)
    expect(session().discount).toEqual({ percentOff: 10, promotionCodeId: 'promo_unit1' })
    expectCleanLogs(deps)
  })
})
