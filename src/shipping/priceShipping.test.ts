import type { ShippingSettings } from '@/settings/shippingValues'
import { CARRIER_OFFERS, CHECKOUT_CARRIERS, FREIGHT_LABEL, LOCAL_DELIVERY_LABEL, MAX_PARCELS, carrierOffers, priceShipping, type PriceInput } from './priceShipping'
import { BUSY_WAIT_MS, RatesUnknown, SECOND_TRY_NEEDS_MS } from './rates'
import type { ShippedLine } from './productShipping'
import type { RateAddress } from './rates'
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
    return { rates: over.rates ?? [rate('UPS', 'Ground', 2420, 5)], messages: 0 }
  }
  const result = priceShipping({ lines: [line(parcel)], subtotalCents: 50_000, address: austin, settings: settings(), quote, log: (text) => logged.push(text), ...over })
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

  test('free from an amount: an order of $249.99 pays the fee, $250.00 is free, and with no amount the fee stands', async () => {
    const offer = async (subtotalCents: number, over: Partial<ShippingSettings['localDelivery'] & object> = {}) =>
      ((await run({ address: pasadena, subtotalCents, settings: local(50, { feeCents: 2000, ...over }) }).result) as { kind: string; label: string; amountCents: number }[]).find((one) => one.kind === 'local_delivery')
    expect(await offer(24_999, { freeFromCents: 25_000 })).toEqual({ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 2000 })
    expect(await offer(25_000, { freeFromCents: 25_000 })).toEqual({ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 0 })
    expect(await offer(99_999_999)).toEqual({ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 2000 })
  })

  test('free from an amount touches local delivery only: a carrier offer and a freight offer keep their price', async () => {
    const free = local(50, { feeCents: 2000, freeFromCents: 25_000 })
    expect(await run({ address: pasadena, subtotalCents: 90_000, settings: free, rates: [rate('UPS', 'Ground', 800, 2)] }).result).toEqual([
      { kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 0 },
      expect.objectContaining({ kind: 'carrier', amountCents: 800 }),
    ])
    expect(await run({ lines: [line(freight(40_000))], address: pasadena, subtotalCents: 90_000, settings: free }).result).toEqual([
      { kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 0 },
      { kind: 'freight', label: FREIGHT_LABEL, amountCents: 40_000 },
    ])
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
    const result = await priceShipping({ lines: [line(parcel)], subtotalCents: 50_000, address: pasadena, settings: local(50), quote: async () => { throw new ShippoError('server', 500) } })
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
    const rates = [rate('UPS', '2nd Day Air', 6960, 2), rate('UPS', 'Ground', 2420, 5), rate('UPS', '3 Day Select', 3100, null), rate('UPS', 'Next Day', 9000, 1)]
    const result = await run({ rates, settings: settings({ handling: { cents: 350 } }) }).result
    expect(result).toEqual([
      // each says the handling that is in its amount: what its tax code is decided from (payments, deliveryTaxCode)
      { kind: 'carrier', label: 'UPS Ground', amountCents: 2770, minDays: 5, maxDays: 5, carrier: 'UPS', serviceToken: 'ups_ground', handlingCents: 350 },
      { kind: 'carrier', label: 'UPS 3 Day Select', amountCents: 3450, carrier: 'UPS', serviceToken: 'ups_3_day_select', handlingCents: 350 },
      { kind: 'carrier', label: 'UPS 2nd Day Air', amountCents: 7310, minDays: 2, maxDays: 2, carrier: 'UPS', serviceToken: 'ups_2nd_day_air', handlingCents: 350 },
    ])
    expect(CARRIER_OFFERS).toBe(3)
  })

  test('the checkout offers UPS only: a mix of UPS, USPS and FedEx gives UPS offers, though the others are cheaper', async () => {
    expect(CHECKOUT_CARRIERS).toEqual(['UPS'])
    const rates = [rate('USPS', 'Priority Mail', 1000, 3), rate('FedEx', 'Home Delivery', 1100, 4), rate('UPS', '2nd Day Air', 6960, 2), rate('FedEx', '2Day', 3000, 2), rate('UPS', 'Ground', 2420, 5), rate('USPS', 'Ground Advantage', 900, 5)]
    expect(await run({ rates }).result).toEqual([
      { kind: 'carrier', label: 'UPS Ground', amountCents: 2420, minDays: 5, maxDays: 5, carrier: 'UPS', serviceToken: 'ups_ground', handlingCents: 0 },
      { kind: 'carrier', label: 'UPS 2nd Day Air', amountCents: 6960, minDays: 2, maxDays: 2, carrier: 'UPS', serviceToken: 'ups_2nd_day_air', handlingCents: 0 },
    ])
    // Dropped before the three cheapest are picked: three UPS services stand, whatever is under them
    const many = [rate('USPS', 'Priority Mail', 100), rate('FedEx', 'Ground', 200), rate('DHL Express', 'x', 300), rate('UPS', 'Ground', 2420, 5), rate('UPS', '3 Day Select', 3100, 3), rate('UPS', '2nd Day Air', 6960, 2), rate('UPS', 'Next Day', 9000, 1)]
    expect(carrierOffers(many, 0).map((offer) => offer.label)).toEqual(['UPS Ground', 'UPS 3 Day Select', 'UPS 2nd Day Air'])
  })

  test('the carrier is matched as Shippo names it, case and spaces ignored, and never by a part of a name', () => {
    const offers = carrierOffers([rate('ups', 'Ground', 1000, 5), rate(' U P S ', 'Next Day', 3000, 1), rate('UPS®', '2nd Day Air', 2000, 2)], 0)
    expect(offers.map((offer) => offer.amountCents)).toEqual([1000, 2000, 3000])
    // USPS holds the letters "ups", and UPS has another carrier of its own name: neither is UPS
    expect(carrierOffers([rate('USPS', 'Priority Mail', 1000), rate('UPS Mail Innovations', 'x', 900), rate('UPSN', 'x', 800), rate('', 'x', 700)], 0)).toEqual([])
  })

  test('only other carriers answered: no_rates as any empty quote, and local delivery is still offered where it applies', async () => {
    const others = [rate('USPS', 'Priority Mail', 1000), rate('FedEx', 'Ground', 1100)]
    expect(await run({ rates: others }).result).toBe('no_rates')
    const near = await run({ rates: others, address: pasadena, settings: settings({ localDelivery: { enabled: true, radiusMiles: 30, feeCents: 4500 } }) }).result
    expect(near).toEqual([{ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 4500 }])
  })

  test('the same carrier and service keeps the cheapest', () => {
    const offers = carrierOffers([rate('UPS', 'Ground', 3000, 5), rate('UPS', 'Ground', 2500, 6), rate('UPS', 'Ground', 2800, 4), rate('UPS', '2nd Day Air', 4000, 2)], 0)
    expect(offers.map((offer) => [offer.label, offer.amountCents])).toEqual([['UPS Ground', 2500], ['UPS 2nd Day Air', 4000]])
  })

  test('a registered mark in a service name is dropped from the label, and the two spellings are one service', () => {
    const offers = carrierOffers([rate('UPS', 'Next Day Air®', 9000, 1), rate('UPS', 'Next Day Air', 8000, 1), rate('UPS', '2nd Day Air A.M.®', 7500, 2)], 0)
    expect(offers.map((offer) => [offer.label, offer.amountCents])).toEqual([['UPS 2nd Day Air A.M.', 7500], ['UPS Next Day Air', 8000]])
  })

  // Seen on the live site 2026-12-22, for one box of 50 lb: UPS Ground Saver at $43.36 in 2 days beside UPS Ground at
  // $24.68 in 1 day. No one would choose the first, and it took one of the three places.
  describe('an offer that another beats', () => {
    const labels = (rates: ShippoRate[]) => carrierOffers(rates, 0).map((offer) => offer.label)

    test('dearer and slower: dropped, and the place goes to the next service', () => {
      const near = [rate('UPS', 'Ground', 2468, 1), rate('UPS', 'Ground Saver', 4336, 2), rate('UPS', '3 Day Select', 5210, 3), rate('UPS', '2nd Day Air', 6110, 2), rate('UPS', 'Next Day Air Saver', 9020, 1), rate('UPS', 'Next Day Air', 9900, 1)]
      // Ground in one day at the lowest price beats every other service to a near address
      expect(labels(near)).toEqual(['UPS Ground'])
      const far = [rate('UPS', 'Ground', 5062, 4), rate('UPS', 'Ground Saver', 7089, 5), rate('UPS', '3 Day Select', 9900, 3), rate('UPS', '2nd Day Air', 14_000, 2), rate('UPS', 'Next Day Air', 21_000, 1)]
      expect(labels(far)).toEqual(['UPS Ground', 'UPS 3 Day Select', 'UPS 2nd Day Air'])
    })

    test('cheaper though slower, or faster though dearer: both stand', () => {
      expect(labels([rate('UPS', 'Ground Saver', 2656, 2), rate('UPS', 'Ground', 2940, 1)])).toEqual(['UPS Ground Saver', 'UPS Ground'])
    })

    test('dearer or equal, and not faster: the same days at a higher price goes, and so does the same price in more days', () => {
      expect(labels([rate('UPS', 'Ground', 3000, 3), rate('UPS', '3 Day Select', 3500, 3)])).toEqual(['UPS Ground'])
      expect(labels([rate('UPS', 'Slow', 3000, 5), rate('UPS', 'Quick', 3000, 2)])).toEqual(['UPS Quick'])
      expect(labels([rate('UPS', 'Quick', 3000, 2), rate('UPS', 'Slow', 3000, 5)])).toEqual(['UPS Quick'])
    })

    test('the same price and the same days: one stands, the first met', () => {
      expect(labels([rate('UPS', 'One', 3000, 2), rate('UPS', 'Other', 3000, 2)])).toEqual(['UPS One'])
    })

    test('days unknown: the offer is kept, and it beats no one', () => {
      expect(labels([rate('UPS', 'Ground', 2468, 1), rate('UPS', 'Ground Saver', 4336, null)])).toEqual(['UPS Ground', 'UPS Ground Saver'])
      expect(labels([rate('UPS', 'Ground', 2468, null), rate('UPS', 'Ground Saver', 4336, 2)])).toEqual(['UPS Ground', 'UPS Ground Saver'])
      // days that are not whole days from 1 are unknown days
      expect(labels([rate('UPS', 'Ground', 2468, 1), rate('UPS', 'Odd', 4336, 0), rate('UPS', 'Half', 5000, 2.5)])).toEqual(['UPS Ground', 'UPS Odd', 'UPS Half'])
    })

    test('a rate that cannot itself be offered (a label too long) beats no one', () => {
      expect(labels([rate('UPS', 'x'.repeat(120), 1000, 1), rate('UPS', 'Ground', 2468, 3)])).toEqual(['UPS Ground'])
    })

    test('another carrier\'s rate beats no one: it is dropped first', () => {
      expect(labels([rate('USPS', 'Priority Mail', 100, 1), rate('UPS', 'Ground', 2468, 3), rate('UPS', '2nd Day Air', 6110, 2)])).toEqual(['UPS Ground', 'UPS 2nd Day Air'])
    })

    test('only a carrier\'s offer is ever dropped: local delivery stands though a carrier is cheaper and as fast, and so does freight', async () => {
      const local = settings({ localDelivery: { enabled: true, radiusMiles: 50, feeCents: 9900 } })
      const near = await run({ rates: [rate('UPS', 'Ground', 2468, 1), rate('UPS', 'Ground Saver', 4336, 2)], settings: local, address: pasadena }).result
      expect((near as { label: string }[]).map((offer) => offer.label)).toEqual([LOCAL_DELIVERY_LABEL, 'UPS Ground'])
      const both = await run({ lines: [line(freight(50_000)), line(parcel)], settings: local, address: pasadena }).result
      expect((both as { label: string }[]).map((offer) => offer.label)).toEqual([LOCAL_DELIVERY_LABEL, FREIGHT_LABEL])
    })
  })

  test('a rate that is not USD, or whose amount is not a positive whole number of cents, is dropped', () => {
    const offers = carrierOffers(
      [
        rate('UPS', 'cad', 100, 3, { currency: 'CAD' as 'USD' }),
        rate('UPS', 'zero', 0),
        rate('UPS', 'negative', -5),
        rate('UPS', 'fractional', 10.5),
        rate('UPS', 'nan', Number.NaN),
        rate('UPS', 'ok', 1234),
      ],
      0,
    )
    expect(offers.map((offer) => offer.label)).toEqual(['UPS ok'])
  })

  test('days Shippo gives that are not whole days from 1 are left off', () => {
    expect(carrierOffers([rate('UPS', 'x', 100, 0), rate('UPS', 'y', 200, 400), rate('UPS', 'z', 300, 2.5)], 0).map((offer) => offer.minDays)).toEqual([undefined, undefined, undefined])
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
    expect(await run({ rates: [rate('UPS', 'x', 0)] }).result).toBe('no_rates')
  })

  test('the checkout\'s signal is handed to the quote', async () => {
    const controller = new AbortController()
    const { result, asked } = run({ signal: controller.signal })
    await result
    expect(asked[0].signal).toBe(controller.signal)
  })
})

describe('the carrier failing', () => {
  // A failure that says nothing of the address (the carrier was not reached, was slow, or is asked too often) is
  // not "no rates": the source says it does not know (RatesUnknown), and the caller asks the customer's page to try again.
  test.each([
    ['server', new ShippoError('server', 503)],
    ['network', new ShippoError('network')],
    ['timeout', new ShippoError('timeout')],
    ['aborted', new ShippoError('aborted')],
    ['rate limited', new ShippoError('rate_limited', 429)],
  ])('%s: the rates are not known (never no_rates), logged once, by its class only', async (_, error) => {
    const logged: string[] = []
    const result = priceShipping({ subtotalCents: 50_000, lines: [line(parcel)], address: austin, settings: settings(), quote: async () => { throw error }, log: (text) => logged.push(text) })
    await expect(result).rejects.toBeInstanceOf(RatesUnknown)
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatch(/^Shipping rates: nothing to offer \(parcels 2, tries 1\)\. Try 1: the carrier could not be asked: Shippo: /)
  })

  test.each([
    ['refused by the guard', new ShippoError('refused')],
    ['a refused shipment', new ShippoError('rejected', 400)],
    ['a bad key', new ShippoError('unauthorized', 401)],
    ['an answer that is not a shipment\'s', new ShippoError('malformed', 200)],
    ['something else', new Error('boom: 1 Test St, Austin')],
  ])('%s is no_rates, logged once, by its class only', async (_, error) => {
    const logged: string[] = []
    const result = await priceShipping({ subtotalCents: 50_000, lines: [line(parcel)], address: austin, settings: settings(), quote: async () => { throw error }, log: (text) => logged.push(text) })
    expect(result).toBe('no_rates')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatch(/^Shipping rates: nothing to offer \(parcels 2, tries 1\)\. Try 1: the carrier could not be asked: Shippo: /)
    expect(logged[0]).not.toMatch(/boom|Test St|Austin|78701/)
  })

  test('a slow carrier given up on by the caller: the rates are not known', async () => {
    const controller = new AbortController()
    const slow: ShippoQuote = (_, signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new ShippoError('aborted'))))
    const result = priceShipping({ subtotalCents: 50_000, lines: [line(parcel)], address: austin, settings: settings(), quote: slow, signal: controller.signal })
    controller.abort()
    await expect(result).rejects.toBeInstanceOf(RatesUnknown)
  })
})

// Shippo's answer sometimes comes back without a carrier's rates (seen on its test key: 4 of 12 quotes for two boxes
// had none, and the same cart priced a minute before and after). So an answer with nothing usable, a network error
// or a 5xx is asked once more, when the call's time allows. Never a third time, and never after a 4xx.
describe('a second try', () => {
  const UPS = [rate('UPS', 'Ground', 2420, 5), rate('UPS', 'Second Day Air', 6960, 2)]
  type Step = ShippoRate[] | Error | { rates: ShippoRate[]; messages: number; busy?: string[] }
  /** A quote that answers each step in turn (the last one again after that), and a clock the test moves. */
  function tried(steps: Step[], over: Partial<PriceInput> & { leftMs?: number[] } = {}) {
    const logged: string[] = []
    let calls = 0
    const quote: ShippoQuote = async () => {
      const step = steps[Math.min(calls, steps.length - 1)]
      calls += 1
      if (step instanceof Error) throw step
      return Array.isArray(step) ? { rates: step, messages: 0 } : step
    }
    const { leftMs: left = [8_000], ...input } = over
    let read = 0
    const budget = { leftMs: () => left[Math.min(read++, left.length - 1)] }
    // The pause before a busy carrier is asked again: recorded with the calls made before it, never slept
    const waits: { ms: number; after: number }[] = []
    const wait = async (ms: number) => { waits.push({ ms, after: calls }) }
    const result = priceShipping({ lines: [line(parcel)], subtotalCents: 50_000, address: austin, settings: settings(), quote, budget, wait, log: (text) => logged.push(text), ...input })
    return { result, logged, calls: () => calls, waits }
  }

  test('rates on the first answer: one call, nothing logged', async () => {
    const { result, logged, calls } = tried([UPS])
    expect((await result as { label: string }[]).map((offer) => offer.label)).toEqual(['UPS Ground', 'UPS Second Day Air'])
    expect(calls()).toBe(1)
    expect(logged).toEqual([])
  })

  test('empty, then rates: the offers are the second answer\'s, two calls, nothing logged', async () => {
    const { result, logged, calls } = tried([[], UPS])
    expect((await result as { label: string }[]).map((offer) => offer.label)).toEqual(['UPS Ground', 'UPS Second Day Air'])
    expect(calls()).toBe(2)
    expect(logged).toEqual([])
  })

  test('empty twice: no_rates, two calls and never a third, and one line that counts and names nothing of the customer', async () => {
    const { result, logged, calls } = tried([{ rates: [], messages: 3 }, { rates: [], messages: 1 }, UPS])
    expect(await result).toBe('no_rates')
    expect(calls()).toBe(2)
    expect(logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: rates none, messages 3. Try 2: rates none, messages 1.'])
    expect(logged[0]).not.toMatch(/Test St|Austin|78701|TX/)
  })

  test('rates that make no offer count as none to offer and are asked again; the line counts them by the carrier\'s name, and a name that is not a plain short one is "other"', async () => {
    const unusable = [rate('USPS', 'Priority Mail', 0), rate('USPS', 'Ground Advantage', 0), rate('Odd\ncarrier: 1 Test St', 'x', 0)]
    const { result, logged, calls } = tried([unusable])
    expect(await result).toBe('no_rates')
    expect(calls()).toBe(2)
    expect(logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: rates USPS 2, other 1, messages 0. Try 2: rates USPS 2, other 1, messages 0.'])
  })

  test('only another carrier answers, twice: no_rates after the second try, and the line still counts every carrier, so what was dropped can be seen', async () => {
    const usps = [rate('USPS', 'Priority Mail', 5310, 3), rate('USPS', 'Ground Advantage', 2900, 5)]
    const { result, logged, calls } = tried([usps, [...usps, rate('FedEx', 'Ground', 3100, 4)], UPS])
    expect(await result).toBe('no_rates')
    expect(calls()).toBe(2)
    expect(logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: rates USPS 2, messages 0. Try 2: rates USPS 2, FedEx 1, messages 0.'])
  })

  test('only another carrier, then UPS with it: the offers are UPS alone, two calls, nothing logged', async () => {
    const usps = [rate('USPS', 'Priority Mail', 5310, 3)]
    const { result, logged, calls } = tried([usps, [...usps, ...UPS]])
    expect((await result as { label: string }[]).map((offer) => offer.label)).toEqual(['UPS Ground', 'UPS Second Day Air'])
    expect(calls()).toBe(2)
    expect(logged).toEqual([])
  })

  test.each([
    ['a network error', new ShippoError('network')],
    ['a 5xx', new ShippoError('server', 503)],
  ])('%s, then rates: the offers, two calls', async (_, error) => {
    const { result, logged, calls } = tried([error, UPS])
    expect((await result as unknown[]).length).toBe(2)
    expect(calls()).toBe(2)
    expect(logged).toEqual([])
  })

  test('a 5xx twice: the rates are not known, two calls, one line with each try\'s class', async () => {
    const { result, logged, calls } = tried([new ShippoError('server', 503), new ShippoError('network')])
    await expect(result).rejects.toBeInstanceOf(RatesUnknown)
    expect(calls()).toBe(2)
    expect(logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: the carrier could not be asked: Shippo: server (503). Try 2: the carrier could not be asked: Shippo: network.'])
  })

  test.each([
    ['a refused shipment (400)', new ShippoError('rejected', 400), 'no_rates'],
    ['a bad key (401)', new ShippoError('unauthorized', 401), 'no_rates'],
    ['too many calls (429)', new ShippoError('rate_limited', 429), 'unknown'],
    ['its own timeout', new ShippoError('timeout'), 'unknown'],
    ['an answer that is not a shipment\'s', new ShippoError('malformed', 200), 'no_rates'],
    ['the key guard', new ShippoError('refused'), 'no_rates'],
    ['something else', new Error('boom'), 'no_rates'],
  ])('%s is never asked again: one call', async (_, error, said) => {
    const { result, logged, calls, waits } = tried([error, UPS])
    if (said === 'unknown') await expect(result).rejects.toBeInstanceOf(RatesUnknown)
    else expect(await result).toBe('no_rates')
    expect(calls()).toBe(1)
    expect(waits).toEqual([])
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatch(/^Shipping rates: nothing to offer \(parcels 2, tries 1\)\. Try 1: the carrier could not be asked: Shippo: /)
  })

  test('a first answer that leaves under four seconds of the call\'s time: one call; exactly four is enough', async () => {
    expect(SECOND_TRY_NEEDS_MS).toBe(4_000)
    const short = tried([[], UPS], { leftMs: [3_999] })
    expect(await short.result).toBe('no_rates')
    expect(short.calls()).toBe(1)
    expect(short.logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 1). Try 1: rates none, messages 0.'])
    const enough = tried([[], UPS], { leftMs: [4_000] })
    expect((await enough.result as unknown[]).length).toBe(2)
    expect(enough.calls()).toBe(2)
  })

  test('a caller that gave up (the signal aborted), or one that names no budget, is not asked again', async () => {
    const controller = new AbortController()
    controller.abort()
    const gone = tried([[], UPS], { signal: controller.signal })
    expect(await gone.result).toBe('no_rates')
    expect(gone.calls()).toBe(1)
    const none = tried([[], UPS], { budget: undefined })
    expect(await none.result).toBe('no_rates')
    expect(none.calls()).toBe(1)
  })

  test('local delivery still stands when the carrier has nothing twice, and the line is still written', async () => {
    const local = settings({ localDelivery: { enabled: true, radiusMiles: 50, feeCents: 2500 } })
    const { result, logged, calls } = tried([[]], { settings: local, address: pasadena })
    expect(await result).toEqual([{ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 2500 }])
    expect(calls()).toBe(2)
    expect(logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: rates none, messages 0. Try 2: rates none, messages 0.'])
  })
})

// UPS, asked too often, answers through Shippo "Too Many Requests" in place of rates (status SUCCESS, no rates: seen
// on the test key 2026-12-22, and the shape of what a customer met on the live site that day: a second address
// typed on one checkout was "not priced", and typed again it was). Asked again at once it says the same. So the
// second try waits, and an answer that still has nothing is "not known", never "no rates for this address".
describe('a carrier that says it is busy', () => {
  const UPS = [rate('UPS', 'Ground', 2420, 5)]
  const busy = (carriers: string[] = ['UPS']) => ({ rates: [] as ShippoRate[], messages: 14, busy: carriers })
  function tried(steps: (ShippoRate[] | { rates: ShippoRate[]; messages: number; busy?: string[] })[], over: Partial<PriceInput> & { leftMs?: number[] } = {}) {
    const logged: string[] = []
    const events: string[] = []
    let calls = 0
    const quote: ShippoQuote = async () => {
      const step = steps[Math.min(calls, steps.length - 1)]
      calls += 1
      events.push('ask')
      return Array.isArray(step) ? { rates: step, messages: 0 } : step
    }
    const { leftMs: left = [8_000], ...input } = over
    let read = 0
    const budget = { leftMs: () => left[Math.min(read++, left.length - 1)] }
    const wait = async (ms: number) => { events.push(`wait ${ms}`) }
    const result = priceShipping({ lines: [line(parcel)], subtotalCents: 50_000, address: austin, settings: settings(), quote, budget, wait, log: (text) => logged.push(text), ...input })
    return { result, logged, events }
  }

  test('busy, then rates: the second try waits first, and the offers are its answer\'s; nothing logged', async () => {
    const { result, logged, events } = tried([busy(), UPS])
    expect((await result as { label: string }[]).map((offer) => offer.label)).toEqual(['UPS Ground'])
    expect(events).toEqual(['ask', `wait ${BUSY_WAIT_MS}`, 'ask'])
    expect(logged).toEqual([])
  })

  test('busy twice: the rates are not known, never no_rates; two calls, never a third, and the line says busy', async () => {
    const { result, logged, events } = tried([busy(), busy(), UPS])
    await expect(result).rejects.toBeInstanceOf(RatesUnknown)
    expect(events).toEqual(['ask', `wait ${BUSY_WAIT_MS}`, 'ask'])
    expect(logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: rates none, messages 14, the carrier was busy. Try 2: rates none, messages 14, the carrier was busy.'])
  })

  test('the wait must fit: with less than the wait and four seconds left the carrier is not asked again, and the rates are not known', async () => {
    const short = tried([busy(), UPS], { leftMs: [SECOND_TRY_NEEDS_MS + BUSY_WAIT_MS - 1] })
    await expect(short.result).rejects.toBeInstanceOf(RatesUnknown)
    expect(short.events).toEqual(['ask'])
    const enough = tried([busy(), UPS], { leftMs: [SECOND_TRY_NEEDS_MS + BUSY_WAIT_MS] })
    expect((await enough.result as unknown[]).length).toBe(1)
    expect(enough.events).toEqual(['ask', `wait ${BUSY_WAIT_MS}`, 'ask'])
  })

  test('the caller gives up during the wait: no second call', async () => {
    const controller = new AbortController()
    const events: string[] = []
    const quote: ShippoQuote = async () => { events.push('ask'); return busy() }
    const wait = async () => { events.push('wait'); controller.abort() }
    const result = priceShipping({ lines: [line(parcel)], subtotalCents: 50_000, address: austin, settings: settings(), quote, budget: { leftMs: () => 8_000 }, wait, signal: controller.signal })
    await expect(result).rejects.toBeInstanceOf(RatesUnknown)
    expect(events).toEqual(['ask', 'wait'])
  })

  test('the last answer decides: busy and then an answer with nothing and no one busy is no_rates', async () => {
    const { result, events } = tried([busy(), { rates: [], messages: 3 }])
    expect(await result).toBe('no_rates')
    expect(events).toEqual(['ask', `wait ${BUSY_WAIT_MS}`, 'ask'])
  })

  test('only a carrier the checkout does not offer is busy: an empty answer as any other, asked again at once, no_rates', async () => {
    const { result, logged, events } = tried([busy(['USPS', 'DHL Express'])])
    expect(await result).toBe('no_rates')
    expect(events).toEqual(['ask', 'ask'])
    expect(logged).toEqual(['Shipping rates: nothing to offer (parcels 2, tries 2). Try 1: rates none, messages 14. Try 2: rates none, messages 14.'])
  })

  test('busy, with another carrier\'s rates in the answer: still busy (the checkout\'s carrier did not say)', async () => {
    const { result, events } = tried([{ rates: [rate('USPS', 'Priority Mail', 5310, 3)], messages: 2, busy: ['UPS'] }])
    await expect(result).rejects.toBeInstanceOf(RatesUnknown)
    expect(events).toEqual(['ask', `wait ${BUSY_WAIT_MS}`, 'ask'])
  })

  test('local delivery still stands when the carrier is busy twice: it is the quote, and the line is written', async () => {
    const local = settings({ localDelivery: { enabled: true, radiusMiles: 50, feeCents: 2500 } })
    const { result, logged } = tried([busy()], { settings: local, address: pasadena })
    expect(await result).toEqual([{ kind: 'local_delivery', label: LOCAL_DELIVERY_LABEL, amountCents: 2500 }])
    expect(logged).toHaveLength(1)
  })

  test('the wait is short enough that a first answer of two seconds leaves room for it inside the call\'s eight', () => {
    expect(BUSY_WAIT_MS).toBeGreaterThanOrEqual(1_000)
    expect(2_000 + BUSY_WAIT_MS + SECOND_TRY_NEEDS_MS).toBeLessThanOrEqual(8_000)
  })
})

describe('what leaves', () => {
  test('nothing sent to the quote or logged carries the customer\'s name, email or phone', async () => {
    const customer = { ...austin, name: 'Pat Q. Customer', email: 'pat@example.com', phone: '555 0199', shipTo: { name: 'Pat Q. Customer' } } as RateAddress
    const { result, asked, logged } = run({ address: customer })
    await result
    const failing = priceShipping({ subtotalCents: 50_000, lines: [line(parcel)], address: customer, settings: settings(), quote: async () => { throw new ShippoError('server', 500) }, log: (text) => logged.push(text) })
    const thrown = await failing.then(() => null, (error: unknown) => error)
    expect(thrown).toBeInstanceOf(RatesUnknown)
    expect(String((thrown as Error).message)).not.toMatch(/Pat|pat@|555|Test St|Austin/)
    expect(logged.length).toBeGreaterThan(0)
    const sent = JSON.stringify(asked[0].shipment)
    for (const private_ of ['Pat', 'Customer', 'pat@example.com', '555 0199', 'email', 'shipTo']) expect(sent).not.toContain(private_)
    expect(asked[0].shipment.to).toEqual({ street1: '1 Test St', city: 'Austin', state: 'TX', zip: '78701' })
    for (const text of logged) expect(text).not.toMatch(/Pat|pat@|555|Test St|Austin/)
  })
})
