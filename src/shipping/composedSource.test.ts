// @vitest-environment node
import type { ShippingSettings } from '@/settings/shippingValues'
import { composedRateSource, setupGap } from './composedSource'
import type { ProductShipping, ShippedLine } from './productShipping'
import { validDraft, type RateAddress, type RateLine, type RateSource } from './rates'
import type { Shipment, ShippoRate } from './shippo'

const SHIP_FROM = { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555-010-0100' }
const SETTINGS: ShippingSettings = { shipFrom: SHIP_FROM, localDelivery: { enabled: true, radiusMiles: 30, feeCents: 9_000 }, handling: { cents: 0 } }
const PARCEL: ProductShipping = { kind: 'parcel', boxes: [{ lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }] }
const FREIGHT: ProductShipping = { kind: 'freight', priceCents: 30_000 }
const FAR: RateAddress = { line1: '9 Far Rd', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' }
const NEAR: RateAddress = { line1: '2 Near St', city: 'Los Angeles', state: 'CA', postal_code: '90013', country: 'US' }
const line = (productId: string): RateLine => ({ variantId: `v-${productId}`, productId, quantity: 1, unitCents: 10_000 })
const RATES: ShippoRate[] = [{ carrier: 'UPS', service: 'Ground', serviceToken: 'ups_ground', amountCents: 6_000, currency: 'USD', estimatedDays: 4 }]

function build(shipping: (ProductShipping | null)[], settings: ShippingSettings, env: { [name: string]: string | undefined }, quote?: (shipment: Shipment, signal?: AbortSignal) => Promise<ShippoRate[]>) {
  const logs: string[] = []
  const asked: Shipment[] = []
  const source = composedRateSource({
    shippingOf: async (lines) => lines.map((one, at): ShippedLine => ({ quantity: one.quantity, shipping: shipping[at] })),
    settings: async () => settings,
    quote: async (shipment, signal) => { asked.push(shipment); return { rates: quote ? await quote(shipment, signal) : RATES, messages: 0 } },
    log: (text) => logs.push(text),
    env,
  })
  return { source, logs, asked }
}

describe('local delivery free from an amount: the subtotal is the lines\' own, price times quantity', () => {
  const settings: ShippingSettings = { ...SETTINGS, localDelivery: { enabled: true, radiusMiles: 30, feeCents: 2_000, freeFromCents: 25_000 } }
  const local = async (lines: RateLine[]) => {
    const { source } = build(lines.map(() => PARCEL), settings, {})
    return ((await source.quote(lines, NEAR)) as { kind: string; amountCents: number }[]).find((offer) => offer.kind === 'local_delivery')?.amountCents
  }
  const of = (quantity: number, unitCents: number): RateLine => ({ variantId: 'v-1', productId: 'p-1', quantity, unitCents })

  test('one piece under the amount pays the fee; a second of it crosses the line and is free on the next quote', async () => {
    expect(await local([of(1, 12_500)])).toBe(2_000)
    expect(await local([of(2, 12_500)])).toBe(0)
    expect(await local([of(1, 24_999)])).toBe(2_000)
    expect(await local([of(1, 20_000), of(1, 5_000)])).toBe(0)
  })

  test('a link\'s calculated shipping: its one stand-in line carries the link\'s subtotal, so the same rule holds', async () => {
    expect(await local([of(1, 24_999)])).toBe(2_000)
    expect(await local([of(1, 250_000)])).toBe(0)
  })
})

describe('setupGap: the one rule that lets the flat test rate answer', () => {
  const shipped = (...shipping: (ProductShipping | null)[]): ShippedLine[] => shipping.map((one) => ({ quantity: 1, shipping: one }))
  test('every line set and a ship-from: no gap', () => {
    expect(setupGap(shipped(PARCEL, FREIGHT), SETTINGS)).toBeNull()
  })
  test('a line not set: its index; ship-from not set: the flag; both: both', () => {
    expect(setupGap(shipped(PARCEL, null, null), SETTINGS)).toEqual({ lines: [1, 2], shipFrom: false })
    expect(setupGap(shipped(PARCEL), { ...SETTINGS, shipFrom: null })).toEqual({ lines: [], shipFrom: true })
    expect(setupGap(shipped(null), { ...SETTINGS, shipFrom: null })).toEqual({ lines: [0], shipFrom: true })
  })
  test('an empty cart is not a set-up reason', () => {
    expect(setupGap([], { shipFrom: null })).toBeNull()
  })
})

describe('the composed source', () => {
  test('everything set up: carriers answer, with carrier, service and the handling in it (none) on the offer, and the flat rate is never used even when on', async () => {
    const { source, asked } = build([PARCEL], SETTINGS, { STORE_TEST_FLAT_RATE_CENTS: '1500' })
    expect(await source.quote([line('p1')], FAR)).toEqual([{ kind: 'carrier', label: 'UPS Ground', amountCents: 6_000, minDays: 4, maxDays: 4, carrier: 'UPS', serviceToken: 'ups_ground', handlingCents: 0 }])
    expect(asked).toHaveLength(1)
  })

  test('a real no_rates stays no_rates: the fallback never hides an address the carriers cannot price', async () => {
    const { source, logs } = build([PARCEL], SETTINGS, { STORE_TEST_FLAT_RATE_CENTS: '1500' }, async () => [])
    expect(await source.quote([line('p1')], FAR)).toBe('no_rates')
    const failing = build([PARCEL], SETTINGS, { STORE_TEST_FLAT_RATE_CENTS: '1500' }, async () => { throw new Error('down') })
    expect(await failing.source.quote([line('p1')], FAR)).toBe('no_rates')
    // the carrier's empty answer is written down, by its counts only
    expect(logs).toEqual(['Shipping rates: nothing to offer (parcels 1, tries 1). Try 1: rates none, messages 0.'])
  })

  test('the call\'s budget is handed to the rule: an empty answer is asked once more when four seconds are left, and not when they are not', async () => {
    const answers: ShippoRate[][] = [[], RATES]
    const twice = build([PARCEL], SETTINGS, {}, async () => answers.shift() ?? [])
    expect(await twice.source.quote([line('p1')], FAR, undefined, { leftMs: () => 6_000 })).toHaveLength(1)
    expect(twice.asked).toHaveLength(2)
    expect(twice.logs).toEqual([])
    const once = build([PARCEL], SETTINGS, {}, async () => [])
    expect(await once.source.quote([line('p1')], FAR, undefined, { leftMs: () => 3_000 })).toBe('no_rates')
    expect(once.asked).toHaveLength(1)
  })

  test('a line not set up, with the variable: the flat test offer; without it: no_rates and one log line naming the product by id', async () => {
    const withFlat = build([PARCEL, null], SETTINGS, { STORE_TEST_FLAT_RATE_CENTS: '1500' })
    expect(await withFlat.source.quote([line('p1'), line('p2')], FAR)).toEqual([{ kind: 'carrier', label: 'Standard shipping (test)', amountCents: 1_500 }])
    expect(withFlat.asked).toEqual([])
    expect(withFlat.logs).toEqual([])
    const without = build([PARCEL, null, null], SETTINGS, {})
    expect(await without.source.quote([line('p1'), line('p2'), line('p2')], FAR)).toBe('no_rates')
    expect(without.logs).toEqual(['Shipping rates: no rates, shipping is not set for product p2'])
    expect(without.asked).toEqual([])
  })

  test('ship-from not set: the same pair, and the log says so', async () => {
    const none = { ...SETTINGS, shipFrom: null }
    expect(await build([PARCEL], none, { STORE_TEST_FLAT_RATE_CENTS: '1500' }).source.quote([line('p1')], NEAR)).toEqual([{ kind: 'carrier', label: 'Standard shipping (test)', amountCents: 1_500 }])
    const without = build([PARCEL, null], none, {})
    expect(await without.source.quote([line('p1'), line('p2')], NEAR)).toBe('no_rates')
    expect(without.logs).toEqual(['Shipping rates: no rates, shipping is not set for product p2; the ship-from address is not set in Settings'])
  })

  test('production ignores the variable: the flat rate never answers', async () => {
    const { source, logs } = build([null], SETTINGS, { STORE_TEST_FLAT_RATE_CENTS: '1500', VERCEL_ENV: 'production', NODE_ENV: 'production' })
    expect(await source.quote([line('p1')], FAR)).toBe('no_rates')
    expect(logs).toHaveLength(1)
  })

  test('a variable that is not a whole number is off', async () => {
    const { source } = build([null], SETTINGS, { STORE_TEST_FLAT_RATE_CENTS: 'abc' })
    expect(await source.quote([line('p1')], FAR)).toBe('no_rates')
  })

  test('a near address gets local delivery first, then the carrier; a freight product gets the freight offer and no Shippo call', async () => {
    const near = build([PARCEL], SETTINGS, {})
    expect((await near.source.quote([line('p1')], NEAR) as { kind: string }[]).map((offer) => offer.kind)).toEqual(['local_delivery', 'carrier'])
    const freight = build([FREIGHT], SETTINGS, {})
    expect(await freight.source.quote([line('p1')], FAR)).toEqual([{ kind: 'freight', label: 'Freight delivery', amountCents: 30_000 }])
    expect(freight.asked).toEqual([])
  })

  test('the carriers time out: local delivery alone for a near address, no_rates for a far one; the signal reaches the quote', async () => {
    let given: AbortSignal | undefined
    const slow = async (_shipment: Shipment, signal?: AbortSignal): Promise<ShippoRate[]> => {
      given = signal
      throw new Error('timeout')
    }
    const controller = new AbortController()
    const near = build([PARCEL], SETTINGS, {}, slow)
    expect(await near.source.quote([line('p1')], NEAR, controller.signal)).toEqual([{ kind: 'local_delivery', label: 'Local delivery', amountCents: 9_000 }])
    expect(given).toBe(controller.signal)
    expect(await build([PARCEL], SETTINGS, {}, slow).source.quote([line('p1')], FAR)).toBe('no_rates')
  })

  test('only street, city, state, ZIP and parcels go to the carrier (the customer is a placeholder)', async () => {
    const { source, asked } = build([PARCEL], SETTINGS, {})
    await source.quote([line('p1')], { ...FAR, line2: 'Unit 4' })
    expect(Object.keys(asked[0].to).sort()).toEqual(['city', 'state', 'street1', 'street2', 'zip'])
    expect(Object.keys(asked[0]).sort()).toEqual(['from', 'parcels', 'to'])
  })

  test('rows or settings that cannot be read throw: the caller takes it as no_rates', async () => {
    const source = composedRateSource({ shippingOf: async () => { throw new Error('db down') }, settings: async () => SETTINGS, quote: async () => ({ rates: [], messages: 0 }), env: { STORE_TEST_FLAT_RATE_CENTS: '1500' } })
    await expect(source.quote([line('p1')], FAR)).rejects.toThrow('db down')
  })

  test('quantity 2 of a set-up parcel product prices twice the boxes', async () => {
    const two = { kind: 'parcel' as const, boxes: [PARCEL.boxes[0], PARCEL.boxes[0]] }
    const { source, asked } = build([two], SETTINGS, {})
    await source.quote([{ ...line('p1'), quantity: 2 }], FAR)
    expect(asked[0].parcels).toHaveLength(4)
    const one = build([PARCEL], SETTINGS, {})
    await one.source.quote([{ ...line('p1'), quantity: 2 }], FAR)
    expect(one.asked[0].parcels).toHaveLength(2)
  })

  test('it fits the seam, and every offer it makes is one the checkout can take', async () => {
    const { source } = build([PARCEL], SETTINGS, {})
    const seam: RateSource = source
    const offers = await seam.quote([line('p1')], NEAR)
    expect(offers).not.toBe('no_rates')
    for (const offer of offers as Exclude<typeof offers, 'no_rates'>) expect(validDraft(offer)).toBe(true)
  })
})
