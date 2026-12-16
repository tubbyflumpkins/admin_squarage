import type { ShippingSettings } from '@/settings/shippingValues'
import { CARRIER_OFFERS, FREIGHT_LABEL, LOCAL_DELIVERY_LABEL, MAX_PARCELS, carrierOffers, carrierRateSource, priceShipping, type PriceInput } from './priceShipping'
import type { ShippedLine } from './productShipping'
import { validDraft, type RateAddress, type RateSource } from './rates'
import { ShippoError, type Shipment, type ShippoQuote, type ShippoRate } from './shippo'
import { zipDistanceMiles } from './zipDistance'

const box = { lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }
const parcel = { kind: 'parcel' as const, boxes: [box, box] }
const freight = (priceCents: number) => ({ kind: 'freight' as const, priceCents })
const line = (shipping: ShippedLine['shipping'], quantity = 1): ShippedLine => ({ quantity, shipping })

const shipFrom = { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555 010 0100' }
const settings = (over: Partial<ShippingSettings> = {}): ShippingSettings => ({ shipFrom, localDelivery: null, handling: { cents: 0 }, ...over })
const austin: RateAddress = { line1: '1 Test St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' }
const pasadena: RateAddress = { line1: '1 Test St', city: 'Pasadena', state: 'CA', postal_code: '91101', country: 'US' }

const rate = (carrier: string, service: string, amountCents: number, days: number | null = 3, over: Partial<ShippoRate> = {}): ShippoRate => ({
  carrier, service, serviceToken: `${carrier}_${service}`.toLowerCase().replace(/\W/g, '_'), amountCents, currency: 'USD', estimatedDays: days, ...over,
})

function run(over: Partial<PriceInput> & { rates?: ShippoRate[] } = {}) {
  const asked: { shipment: Shipment; signal?: AbortSignal }[] = []
  const logged: string[] = []
  const quote: ShippoQuote = async (shipment, signal) => {
    asked.push({ shipment, signal })
    return over.rates ?? [rate('UPS', 'Ground', 2420, 5)]
  }
  const result = priceShipping({ lines: [line(parcel)], address: austin, settings: settings(), quote, log: (text) => logged.push(text), ...over })
  return { result, asked, logged }
}

describe('not priceable', () => {
  test('a line whose shipping is not set makes the whole cart no_rates, and no one is asked', async () => {
    const { result, asked } = run({ lines: [line(parcel), line(null)] })
    expect(await result).toBe('no_rates')
    expect(asked).toEqual([])
  })

  test('not set beats freight and local delivery too', async () => {
    const { result } = run({ lines: [line(freight(5000)), line(null)], settings: settings({ localDelivery: { enabled: true, radiusMiles: 50, feeCents: 0 } }), address: pasadena })
    expect(await result).toBe('no_rates')
  })

  test('no ship-from is no_rates, with no one asked, even for freight', async () => {
    for (const lines of [[line(parcel)], [line(freight(5000))]]) {
      const { result, asked } = run({ lines, settings: settings({ shipFrom: null }) })
      expect(await result).toBe('no_rates')
      expect(asked).toEqual([])
    }
  })

  test('an empty cart is no_rates', async () => {
    expect(await run({ lines: [] }).result).toBe('no_rates')
  })
})

describe('local delivery', () => {
  const miles = zipDistanceMiles('90012', '91101') as number
  const local = (radiusMiles: number, over: Partial<ShippingSettings['localDelivery'] & object> = {}) => settings({ localDelivery: { enabled: true, radiusMiles, feeCents: 2500, ...over } })

  test('inside the radius it is offered at its fee, first, beside the carrier offers', async () => {
    const { result } = run({ address: pasadena, settings: local(miles + 1), rates: [rate('UPS', 'Ground', 800, 2)] })
    expect(await result).toEqual([
      { kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 2500 },
      expect.objectContaining({ kind: 'carrier', label: 'UPS Ground', amountCents: 800 }),
    ])
  })

  test('exactly at the radius it is offered; a hair less and it is not', async () => {
    expect(await run({ address: pasadena, settings: local(miles) }).result).toContainEqual({ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 2500 })
    const outside = await run({ address: pasadena, settings: local(miles - 0.001) }).result
    expect(outside).not.toBe('no_rates')
    expect(outside).not.toContainEqual(expect.objectContaining({ kind: 'local_delivery' }))
  })

  test('a fee of 0 is a free local delivery', async () => {
    expect(await run({ address: pasadena, settings: local(50, { feeCents: 0 }) }).result).toContainEqual({ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 0 })
  })

  test('off, not set, or a ZIP outside the table: not offered', async () => {
    for (const [address, setting] of [
      [pasadena, local(50, { enabled: false })],
      [pasadena, settings({ localDelivery: null })],
      [austin, local(5000)],
      [{ ...pasadena, postal_code: '00000' }, local(5000)],
      [pasadena, settings({ shipFrom: { ...shipFrom, zip: '78701' }, localDelivery: { enabled: true, radiusMiles: 5000, feeCents: 0 } })],
    ] as const) {
      const result = await run({ address, settings: setting }).result
      expect(result).not.toContainEqual(expect.objectContaining({ kind: 'local_delivery' }))
    }
  })

  test('the address must be in the ship-from\'s state: a California ZIP typed with another state is not local', async () => {
    const wrongState = await run({ address: { ...pasadena, state: 'TX' }, settings: local(50) }).result
    expect(wrongState).not.toContainEqual(expect.objectContaining({ kind: 'local_delivery' }))
    expect(await run({ address: { ...pasadena, state: ' ca ' }, settings: local(50) }).result).toContainEqual(expect.objectContaining({ kind: 'local_delivery' }))
  })

  test('local delivery alone is a quote when the carrier fails', async () => {
    const result = await priceShipping({ lines: [line(parcel)], address: pasadena, settings: local(50), quote: async () => { throw new ShippoError('server', 500) } })
    expect(result).toEqual([{ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 2500 }])
  })

  test('local delivery with freight: both, local first', async () => {
    const { result, asked } = run({ lines: [line(freight(40_000))], address: pasadena, settings: local(50) })
    expect((await result as { kind: string }[]).map((offer) => offer.kind)).toEqual(['local_delivery', 'freight'])
    expect(asked).toEqual([])
  })
})

describe('freight', () => {
  test('any freight line: one offer, price times quantity summed, parcels ride free, and no carrier is asked', async () => {
    const { result, asked } = run({ lines: [line(freight(30_000), 2), line(parcel, 3), line(freight(5_000), 1)] })
    expect(await result).toEqual([{ kind: 'freight', label: FREIGHT_LABEL, amountCents: 65_000 }])
    expect(asked).toEqual([])
  })

  test('a freight price of 0 is a free freight offer', async () => {
    expect(await run({ lines: [line(freight(0))] }).result).toEqual([{ kind: 'freight', label: FREIGHT_LABEL, amountCents: 0 }])
  })

  test('handling is not added to freight', async () => {
    expect(await run({ lines: [line(freight(100))], settings: settings({ handling: { cents: 500 } }) }).result).toEqual([{ kind: 'freight', label: FREIGHT_LABEL, amountCents: 100 }])
  })

  test('a sum no offer can hold makes the whole cart no_rates, even with local delivery that would stand', async () => {
    expect(await run({ lines: [line(freight(10_000_000), 99)] }).result).toBe('no_rates')
    const withLocal = run({ lines: [line(freight(10_000_000), 99), line(parcel)], address: pasadena, settings: settings({ localDelivery: { enabled: true, radiusMiles: 50, feeCents: 0 } }) })
    expect(await withLocal.result).toBe('no_rates')
    expect(withLocal.asked).toEqual([])
    // Just under the ceiling is still a freight offer
    expect(await run({ lines: [line(freight(9_999_999), 10)] }).result).toEqual([{ kind: 'freight', label: FREIGHT_LABEL, amountCents: 99_999_990 }])
  })
})

describe('carrier offers', () => {
  test('one quote holds every box of every line, each unit repeated by its quantity', async () => {
    const one = { kind: 'parcel' as const, boxes: [{ ...box, weightLb: 9.5 }] }
    const { result, asked } = run({ lines: [line(parcel, 2), line(one, 3)] })
    await result
    expect(asked).toHaveLength(1)
    expect(asked[0].shipment.parcels).toHaveLength(2 * 2 + 3)
    expect(asked[0].shipment.parcels.filter((p) => p.weightLb === 9.5)).toHaveLength(3)
  })

  test('the three cheapest after handling, labelled carrier and service, with days', async () => {
    const rates = [rate('UPS', '2nd Day Air', 6960, 2), rate('USPS', 'Priority Mail', 5310, 3), rate('UPS', 'Ground', 2420, 5), rate('FedEx', 'Home Delivery', 3100, null), rate('UPS', 'Next Day', 9000, 1)]
    const result = await run({ rates, settings: settings({ handling: { cents: 350 } }) }).result
    expect(result).toEqual([
      { kind: 'carrier', label: 'UPS Ground', amountCents: 2770, minDays: 5, maxDays: 5, carrier: 'UPS', serviceToken: 'ups_ground' },
      { kind: 'carrier', label: 'FedEx Home Delivery', amountCents: 3450, carrier: 'FedEx', serviceToken: 'fedex_home_delivery' },
      { kind: 'carrier', label: 'USPS Priority Mail', amountCents: 5660, minDays: 3, maxDays: 3, carrier: 'USPS', serviceToken: 'usps_priority_mail' },
    ])
    expect(CARRIER_OFFERS).toBe(3)
  })

  test('the same carrier and service keeps the cheapest', () => {
    const offers = carrierOffers([rate('UPS', 'Ground', 3000, 5), rate('UPS', 'Ground', 2500, 6), rate('UPS', 'Ground', 2800, 4), rate('UPS', '2nd Day Air', 4000, 2)], 0)
    expect(offers.map((offer) => [offer.label, offer.amountCents])).toEqual([['UPS Ground', 2500], ['UPS 2nd Day Air', 4000]])
    // The same service of another carrier is another offer
    expect(carrierOffers([rate('UPS', 'Ground', 1000), rate('FedEx', 'Ground', 1100)], 0)).toHaveLength(2)
  })

  test('a registered mark in a service name is dropped from the label, and the two spellings are one service', () => {
    const offers = carrierOffers([rate('UPS', 'Next Day Air®', 9000, 1), rate('UPS', 'Next Day Air', 8000, 1), rate('UPS', '2nd Day Air A.M.®', 9500, 2)], 0)
    expect(offers.map((offer) => [offer.label, offer.amountCents])).toEqual([['UPS Next Day Air', 8000], ['UPS 2nd Day Air A.M.', 9500]])
  })

  test('a rate that is not USD, or whose amount is not a positive whole number of cents, is dropped', () => {
    const offers = carrierOffers(
      [
        rate('A', 'cad', 100, 3, { currency: 'CAD' as 'USD' }),
        rate('B', 'zero', 0),
        rate('C', 'negative', -5),
        rate('D', 'fractional', 10.5),
        rate('E', 'nan', Number.NaN),
        rate('F', 'ok', 1234),
      ],
      0,
    )
    expect(offers.map((offer) => offer.label)).toEqual(['F ok'])
  })

  test('days Shippo gives that are not whole days from 1 are left off', () => {
    expect(carrierOffers([rate('A', 'x', 100, 0), rate('B', 'y', 200, 400), rate('C', 'z', 300, 2.5)], 0).map((offer) => offer.minDays)).toEqual([undefined, undefined, undefined])
  })

  test('more than 20 parcels: no carrier is asked, and with nothing else it is no_rates', async () => {
    const eleven = { kind: 'parcel' as const, boxes: Array(10).fill(box) }
    const twenty = run({ lines: [line(eleven, 2)] })
    expect(await twenty.result).not.toBe('no_rates')
    expect(twenty.asked[0].shipment.parcels).toHaveLength(MAX_PARCELS)
    const twentyOne = run({ lines: [line(eleven, 2), line({ kind: 'parcel', boxes: [box] })] })
    expect(await twentyOne.result).toBe('no_rates')
    expect(twentyOne.asked).toEqual([])
  })

  test('no rates from the carrier is no_rates', async () => {
    expect(await run({ rates: [] }).result).toBe('no_rates')
    expect(await run({ rates: [rate('A', 'x', 0)] }).result).toBe('no_rates')
  })

  test('the checkout\'s signal is handed to the quote', async () => {
    const controller = new AbortController()
    const { result, asked } = run({ signal: controller.signal })
    await result
    expect(asked[0].signal).toBe(controller.signal)
  })
})

describe('the carrier failing', () => {
  test.each([
    ['server', new ShippoError('server', 503)],
    ['timeout', new ShippoError('timeout')],
    ['aborted', new ShippoError('aborted')],
    ['refused by the guard', new ShippoError('refused')],
    ['rate limited', new ShippoError('rate_limited', 429)],
    ['something else', new Error('boom: 1 Test St, Austin')],
  ])('%s is no_rates, logged once, by its class only', async (_, error) => {
    const logged: string[] = []
    const result = await priceShipping({ lines: [line(parcel)], address: austin, settings: settings(), quote: async () => { throw error }, log: (text) => logged.push(text) })
    expect(result).toBe('no_rates')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatch(/^Shipping rates: the carrier could not be asked: Shippo: /)
    expect(logged[0]).not.toMatch(/boom|Test St|Austin|78701/)
  })

  test('a slow carrier given up on by the caller is no_rates', async () => {
    const controller = new AbortController()
    const slow: ShippoQuote = (_, signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new ShippoError('aborted'))))
    const result = priceShipping({ lines: [line(parcel)], address: austin, settings: settings(), quote: slow, signal: controller.signal })
    controller.abort()
    expect(await result).toBe('no_rates')
  })
})

describe('what leaves', () => {
  test('nothing sent to the quote or logged carries the customer\'s name, email or phone', async () => {
    const customer = { ...austin, name: 'Pat Q. Customer', email: 'pat@example.com', phone: '555 0199', shipTo: { name: 'Pat Q. Customer' } } as RateAddress
    const { result, asked, logged } = run({ address: customer })
    await result
    const failing = await priceShipping({ lines: [line(parcel)], address: customer, settings: settings(), quote: async () => { throw new ShippoError('server', 500) }, log: (text) => logged.push(text) })
    expect(failing).toBe('no_rates')
    const sent = JSON.stringify(asked[0].shipment)
    for (const private_ of ['Pat', 'Customer', 'pat@example.com', '555 0199', 'email', 'shipTo']) expect(sent).not.toContain(private_)
    expect(asked[0].shipment.to).toEqual({ street1: '1 Test St', city: 'Austin', state: 'TX', zip: '78701' })
    for (const text of logged) expect(text).not.toMatch(/Pat|pat@|555|Test St|Austin/)
  })
})

describe('the rate source', () => {
  const lines = [{ variantId: 'v1', productId: 'p1', quantity: 2, unitCents: 1000 }]

  test('reads each line\'s shipping and the settings, then prices', async () => {
    const quote = vi.fn<ShippoQuote>(async () => [rate('UPS', 'Ground', 1500, 4)])
    const source = carrierRateSource({ shippingOf: async () => [line(parcel, 2)], settings: async () => settings(), quote })
    const result = await source.quote(lines, austin)
    expect(result).toEqual([expect.objectContaining({ label: 'UPS Ground', amountCents: 1500 })])
    expect(quote.mock.calls[0][0].parcels).toHaveLength(4)
  })

  test('it fits the seam, and every offer it makes is one the checkout can take', async () => {
    const source: RateSource = carrierRateSource({ shippingOf: async () => [line(parcel)], settings: async () => settings({ localDelivery: { enabled: true, radiusMiles: 50, feeCents: 0 } }), quote: async () => [rate('UPS', 'Ground', 1500, 4), rate('USPS', 'Priority Mail', 900, null)] })
    const offers = await source.quote(lines, pasadena)
    expect(offers).not.toBe('no_rates')
    expect(offers).toHaveLength(3)
    for (const offer of offers as Exclude<typeof offers, 'no_rates'>) expect(validDraft(offer)).toBe(true)
  })

  test('a read that fails throws, for the caller to take as no_rates', async () => {
    const quote = vi.fn<ShippoQuote>()
    const source = carrierRateSource({ shippingOf: async () => { throw new Error('db down') }, settings: async () => settings(), quote })
    await expect(source.quote(lines, austin)).rejects.toThrow('db down')
    expect(quote).not.toHaveBeenCalled()
  })

  test('the signal reaches the carrier', async () => {
    const controller = new AbortController()
    const quote = vi.fn<ShippoQuote>(async () => [])
    await carrierRateSource({ shippingOf: async () => [line(parcel)], settings: async () => settings(), quote }).quote(lines, austin, controller.signal)
    expect(quote.mock.calls[0][1]).toBe(controller.signal)
  })
})
