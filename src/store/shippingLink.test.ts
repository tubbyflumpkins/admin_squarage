// @vitest-environment node
import { composedRateSource } from '@/shipping/composedSource'
import type { ProductShipping, ShippedLine } from '@/shipping/productShipping'
import type { RateLine } from '@/shipping/rates'
import type { Shipment, ShippoRate } from '@/shipping/shippo'
import type { ShippingSettings } from '@/settings/shippingValues'
import { createTurns, storeLimits } from './checkoutCore'
import { CUSTOMER, SECRET, expectCleanLogs, fakeDeps, invoiceRow, shelfRow, type FakeDeps } from './checkoutFakes'
import type { LinkRow } from './link'
import { createShippingHandler } from './shipping'
import { createStartHandler } from './start'

// The shipping call for a link's checkout: calculated (the "Ships like" variant stands in for the line, through the
// composed rate source), fixed (one offer, the link's amount) and free (one offer, 0), the last two with no carrier call.

const BEARER = `Bearer ${SECRET}`
const TOKEN = shelfRow().token
const SHIP_FROM = { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555-010-0100' }
const SETTINGS: ShippingSettings = { shipFrom: SHIP_FROM, localDelivery: { enabled: true, radiusMiles: 30, feeCents: 9_000 }, handling: { cents: 0 } }
const PARCEL: ProductShipping = { kind: 'parcel', boxes: [{ lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }] }
const RATES: ShippoRate[] = [{ carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 6_000, currency: 'USD', estimatedDays: 4 }]
const FAR = { line1: CUSTOMER.line1, city: CUSTOMER.city, state: 'TX', postal_code: CUSTOMER.postal_code, country: 'US' }
const NEAR = { line1: '2 Near St', city: 'Los Angeles', state: 'CA', postal_code: '90013', country: 'US' }

function setup(link: LinkRow[] = [shelfRow()], env: { [name: string]: string | undefined } = {}, setUp: (variantId: string | null) => ProductShipping | null = (variantId) => (variantId === 'v-ship' ? PARCEL : null)) {
  const limits = storeLimits()
  const turns = createTurns()
  const start = createStartHandler(limits, turns)
  const shipping = createShippingHandler(limits, turns)
  const seen = { shippingOf: [] as RateLine[][], shippo: [] as Shipment[] }
  const rates = composedRateSource({
    shippingOf: async (lines) => {
      seen.shippingOf.push(lines.map((one) => ({ ...one })))
      return lines.map((one): ShippedLine => ({ quantity: one.quantity, shipping: setUp(one.variantId) }))
    },
    settings: async () => SETTINGS,
    quote: async (shipment) => {
      seen.shippo.push(shipment)
      return { rates: RATES, messages: 0 }
    },
    log: () => {},
    env,
  })
  const deps = fakeDeps({ rates })
  deps.labs.set(link)
  const begin = async (delivery = 'ship') => {
    const answer = await start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body: { source: { kind: 'link', token: TOKEN, option: 1 }, delivery } }, deps)
    return (answer.body as { checkoutId: string }).checkoutId
  }
  const address = (d: FakeDeps, checkoutId: string, to: typeof FAR = FAR) =>
    shipping({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', checkoutId, body: { name: CUSTOMER.name, phone: CUSTOMER.phone, address: to } }, d)
  return { deps, seen, begin, address }
}

type Quoted = { options: { id: string; kind: string; label: string; amountCents: number }[]; selectedId: string | null; totals: Record<string, number>; problem?: string }
const quoted = (answer: { body: unknown }) => answer.body as Quoted

describe('calculated', () => {
  test('the "Ships like" variant stands in for the line: its boxes go through the composed source, quantity 1, and the carrier\'s offer is stored and sent with the address', async () => {
    const { deps, seen, begin, address } = setup()
    const id = await begin()
    const answer = await address(deps, id)
    expect(answer.status).toBe(200)
    expect(quoted(answer).options).toEqual([expect.objectContaining({ kind: 'carrier', label: 'UPS Ground', amountCents: 6_000 })])
    // the rate source was given the variant's own line, with its product found, never the link's (null) ids
    expect(seen.shippingOf).toEqual([[{ variantId: 'v-ship', productId: 'p-ship', quantity: 1, unitCents: 120_000 }]])
    expect(seen.shippo).toHaveLength(1)
    // one Stripe update, address and offers together
    const [update] = deps.stripe.of('update')
    expect(update.update).toMatchObject({ collected_information: expect.anything(), shipping_options: [expect.anything()] })
    const row = deps.db.held.get(id)!
    expect(row.offers?.options).toHaveLength(1)
    expect(row.offers?.options[0]).toMatchObject({ kind: 'carrier', carrier: 'UPS', serviceToken: 'ups_ground' })
    expectCleanLogs(deps)
  })

  test('an address near the studio is also offered local delivery, first', async () => {
    const { deps, begin, address } = setup()
    const id = await begin()
    const answer = quoted(await address(deps, id, NEAR))
    expect(answer.options.map((option) => option.kind)).toEqual(['local_delivery', 'carrier'])
    expect(answer.options[0]).toMatchObject({ label: 'Local delivery', amountCents: 9_000 })
    expect(answer.selectedId).toBe(answer.options[0].id)
  })

  test('shipping_weight_lb on the link prices nothing: the same offer with or without one', async () => {
    const a = setup([shelfRow({ shippingWeightLb: null })])
    const b = setup([shelfRow({ shippingWeightLb: 400 })])
    const ours = async (s: ReturnType<typeof setup>) => quoted(await s.address(s.deps, await s.begin())).options.map((option) => ({ kind: option.kind, label: option.label, amountCents: option.amountCents }))
    expect(await ours(a)).toEqual(await ours(b))
  })

  test('no "Ships like" variant on the link is a set-up gap: no_rates, nothing written to Stripe, the address not stored', async () => {
    const { deps, begin, address } = setup([shelfRow({ shipsLikeVariantId: null })])
    const id = await begin()
    const answer = await address(deps, id)
    expect(answer).toEqual({ status: 200, body: { options: [], problem: 'no_rates' } })
    expect(deps.stripe.of('update')).toEqual([])
    expect(deps.db.held.get(id)?.shipTo).toBeNull()
  })

  test('a variant that is gone, or one with no shipping set up, is the same gap', async () => {
    for (const rows of [[shelfRow({ shipsLikeVariantId: 'v-gone' })], [shelfRow({ shipsLikeVariantId: 'v-ship' })]]) {
      const { deps, begin, address } = setup(rows, {}, () => null)
      expect(await address(deps, await begin())).toEqual({ status: 200, body: { options: [], problem: 'no_rates' } })
    }
  })

  test('the flat test rate answers a gap outside production only, as it does for a cart', async () => {
    const dev = setup([shelfRow({ shipsLikeVariantId: null })], { STORE_TEST_FLAT_RATE_CENTS: '1500' })
    const got = quoted(await dev.address(dev.deps, await dev.begin()))
    expect(got.options).toEqual([expect.objectContaining({ kind: 'carrier', label: 'Standard shipping (test)', amountCents: 1_500 })])
    expect(dev.seen.shippo).toEqual([])
    const live = setup([shelfRow({ shipsLikeVariantId: null })], { STORE_TEST_FLAT_RATE_CENTS: '1500', VERCEL_ENV: 'production', NODE_ENV: 'production' })
    expect(await live.address(live.deps, await live.begin())).toEqual({ status: 200, body: { options: [], problem: 'no_rates' } })
  })

  test('a link whose "Ships like" variant is real is priced even when the flat rate is on: real prices win', async () => {
    const { deps, begin, address } = setup([shelfRow()], { STORE_TEST_FLAT_RATE_CENTS: '1500' })
    expect(quoted(await address(deps, await begin())).options[0]).toMatchObject({ label: 'UPS Ground' })
  })
})

describe('fixed and free', () => {
  test('fixed: exactly one offer, kind fixed, the link\'s amount, a plain label; no carrier is asked and no set-up is needed', async () => {
    const { deps, seen, begin, address } = setup([shelfRow({ shippingCents: 18_500, shipsLikeVariantId: null })])
    const id = await begin()
    const answer = quoted(await address(deps, id))
    expect(answer.options).toEqual([{ id: expect.any(String), kind: 'fixed', label: 'Shipping', amountCents: 18_500 }])
    expect(answer.selectedId).toBe(answer.options[0].id)
    expect(seen.shippo).toEqual([])
    expect(seen.shippingOf).toEqual([])
    expect(deps.stripe.of('update')).toHaveLength(1)
    expect(deps.db.held.get(id)?.offers?.options).toEqual([expect.objectContaining({ kind: 'fixed', label: 'Shipping', amountCents: 18_500 })])
    // near the studio too: still one offer, no local delivery
    expect(quoted(await address(deps, id, NEAR)).options).toHaveLength(1)
  })

  test('free: exactly one offer, kind free, 0, "Free shipping"', async () => {
    const { deps, seen, begin, address } = setup([shelfRow({ shippingCents: 0, shipsLikeVariantId: null })])
    const answer = quoted(await address(deps, await begin()))
    expect(answer.options).toEqual([{ id: expect.any(String), kind: 'free', label: 'Free shipping', amountCents: 0 }])
    expect(answer.totals.shippingCents).toBe(0)
    expect(seen.shippo).toEqual([])
  })

  test('an invoice with fixed delivery is the same: its amount, one offer', async () => {
    const row = invoiceRow({ shippingCents: 4_000 })
    ;(row.render as { delivery: string }).delivery = 'fixed'
    const { deps, begin, address } = setup([row])
    expect(quoted(await address(deps, await begin())).options).toEqual([expect.objectContaining({ kind: 'fixed', label: 'Shipping', amountCents: 4_000 })])
  })

  test('a rate source that must not be asked is not: fixed and free work while Shippo is down', async () => {
    const { deps, begin, address } = setup([shelfRow({ shippingCents: 5_000 })])
    deps.rates = { quote: async () => { throw new Error('Shippo is down') } }
    expect(quoted(await address(deps, await begin())).options).toHaveLength(1)
  })
})

describe('what is no longer so', () => {
  test('a link re-priced since the checkout was made is not priced for: expired, so the page starts again', async () => {
    const { deps, begin, address } = setup()
    const id = await begin()
    deps.labs.set([shelfRow({ priceCents: 110_000 })])
    expect(await address(deps, id)).toEqual({ status: 409, body: { problem: 'expired' } })
    expect(deps.stripe.of('update')).toEqual([])
    expect(deps.db.held.get(id)?.shipTo).toBeNull()
  })

  test('a revoked link, or one whose shipping changed to fixed, the same', async () => {
    for (const change of [{ status: 'revoked' }, { shippingCents: 5_000 }]) {
      const { deps, begin, address } = setup()
      const id = await begin()
      deps.labs.set([shelfRow(change)])
      expect(await address(deps, id)).toEqual({ status: 409, body: { problem: 'expired' } })
    }
  })

  test('a link that has been paid is closed, with no token, though this checkout is still open', async () => {
    const { deps, begin, address } = setup()
    const id = await begin()
    deps.labs.orders.set(TOKEN, { checkoutId: '99999999-9999-4999-8999-999999999999', statusToken: 'otherCheckoutsTokenAbCdEfGhIjKlMn' })
    expect(await address(deps, id)).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(deps.stripe.of('update')).toEqual([])
    // and its session is not left payable: expired, its row ended
    expect(deps.db.held.get(id)?.status).toBe('expired')
    expect(deps.stripe.open()).toEqual([])
    const byHand = setup()
    const other = await byHand.begin()
    byHand.deps.labs.set([shelfRow({ status: 'paid' })])
    expect(await byHand.address(byHand.deps, other)).toEqual({ status: 409, body: { problem: 'closed' } })
    expect(byHand.deps.stripe.open()).toEqual([])
  })

  test('a link changed or revoked answers expired and leaves no payable session behind, even one that already holds an address', async () => {
    const { deps, begin, address } = setup([shelfRow({ shippingCents: 5_000 })])
    const id = await begin()
    expect((await address(deps, id)).status).toBe(200)
    expect(deps.stripe.open()).toHaveLength(1)
    deps.labs.set([shelfRow({ shippingCents: 5_000, priceCents: 1_000_000 })])
    expect(await address(deps, id, NEAR)).toEqual({ status: 409, body: { problem: 'expired' } })
    expect(deps.stripe.open()).toEqual([])
    expect(deps.db.held.get(id)?.status).toBe('expired')
  })

  test('a pickup invoice takes no address: pickup', async () => {
    const { deps, begin, address } = setup([invoiceRow()])
    expect(await address(deps, await begin('pickup'))).toEqual({ status: 409, body: { problem: 'pickup' } })
  })

  test('the link not readable: retry, with no token in the log', async () => {
    const { deps, begin, address } = setup()
    const id = await begin()
    deps.labs.failNext = true
    expect(await address(deps, id)).toEqual({ status: 503, body: { problem: 'retry' } })
    expectCleanLogs(deps)
    expect(deps.logs).toHaveLength(1)
  })
})

describe('a cart is priced as before', () => {
  test('a cart\'s checkout does not read labs at all', async () => {
    const limits = storeLimits()
    const turns = createTurns()
    const start = createStartHandler(limits, turns)
    const shipping = createShippingHandler(limits, turns)
    const deps = fakeDeps()
    const answer = await start({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', body: { source: { kind: 'cart', lines: [{ variantId: 'v-oak', quantity: 1 }] }, delivery: 'ship' } }, deps)
    const id = (answer.body as { checkoutId: string }).checkoutId
    const got = await shipping({ authorization: BEARER, callerIp: '10.0.0.1', clientIp: '203.0.113.7', checkoutId: id, body: { name: CUSTOMER.name, address: FAR } }, deps)
    expect(got.status).toBe(200)
    expect(deps.labs.calls).toEqual([])
  })
})
