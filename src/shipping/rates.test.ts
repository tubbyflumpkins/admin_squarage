import { MAX_OFFERS, orderOffers, validDraft, type OfferDraft } from './rates'
import { TEST_FLAT_RATE_LABEL, testFlatRateCents, testFlatRateSource } from './testFlatRate'

const address = { line1: '1 Test St', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } as const
const lines = [{ variantId: 'v1', productId: 'p1', quantity: 1, unitCents: 100 }]
const carrier = (label: string, amountCents: number): OfferDraft => ({ kind: 'carrier', label, amountCents })

test('local delivery is first when present, whatever it costs; the rest go by price, ties as they came', () => {
  const ordered = orderOffers([
    carrier('Ground', 6_200),
    carrier('Air', 14_800),
    { kind: 'local_delivery', label: 'Local delivery', amountCents: 9_000 },
    carrier('Saver', 6_200),
    carrier('Post', 4_500),
  ])
  expect(ordered.map((offer) => offer.label)).toEqual(['Local delivery', 'Post', 'Ground', 'Saver', 'Air'])
})

test('with no local delivery it is price alone, and the input is not reordered in place', () => {
  const drafts = [carrier('B', 300), carrier('A', 100), { kind: 'freight', label: 'Freight', amountCents: 200 } as OfferDraft]
  expect(orderOffers(drafts).map((offer) => offer.label)).toEqual(['A', 'Freight', 'B'])
  expect(drafts.map((offer) => offer.label)).toEqual(['B', 'A', 'Freight'])
  expect(orderOffers([])).toEqual([])
})

test('at most five: the cheapest are kept, and local delivery is never the one cut', () => {
  const many = [carrier('f', 600), carrier('e', 500), carrier('d', 400), carrier('c', 300), carrier('b', 200), carrier('a', 100)]
  expect(MAX_OFFERS).toBe(5)
  expect(orderOffers(many).map((offer) => offer.label)).toEqual(['a', 'b', 'c', 'd', 'e'])
  const withLocal = [...many, { kind: 'local_delivery', label: 'Local', amountCents: 99_999 } as OfferDraft]
  expect(orderOffers(withLocal).map((offer) => offer.label)).toEqual(['Local', 'a', 'b', 'c', 'd'])
})

test('a draft may say the handling in its amount: whole cents from 0, or nothing', () => {
  expect(validDraft({ ...carrier('Ground', 100), handlingCents: 0 })).toBe(true)
  expect(validDraft({ ...carrier('Ground', 825), handlingCents: 725 })).toBe(true)
  for (const bad of [-1, 1.5, Number.NaN]) expect(validDraft({ ...carrier('Ground', 100), handlingCents: bad }), String(bad)).toBe(false)
})

test('a draft Stripe could not take is not valid', () => {
  expect(validDraft(carrier('Ground', 0))).toBe(true)
  expect(validDraft({ ...carrier('Ground', 100), minDays: 3, maxDays: 5 })).toBe(true)
  for (const bad of [carrier('', 100), carrier('   ', 100), carrier('Ground', -1), carrier('Ground', 1.5), carrier('Ground', 100_000_000), { ...carrier('Ground', 1), minDays: 5, maxDays: 3 }, { ...carrier('Ground', 1), maxDays: 0 }]) {
    expect(validDraft(bad), JSON.stringify(bad)).toBe(false)
  }
})

test('the test flat rate: one carrier offer, labelled as a test, at the amount the variable holds', async () => {
  expect(await testFlatRateSource({ STORE_TEST_FLAT_RATE_CENTS: '1500' }).quote(lines, address)).toEqual([{ kind: 'carrier', label: 'Standard shipping (test)', amountCents: 1_500 }])
  expect(TEST_FLAT_RATE_LABEL).toContain('(test)')
  expect(testFlatRateCents({ STORE_TEST_FLAT_RATE_CENTS: ' 0 ' })).toBe(0)
})

test('the test flat rate is off when unset, when it is not a whole number, and always in production', async () => {
  for (const value of [undefined, '', '  ', '12.5', '-5', '1e3', 'abc', '15 00', '12345678']) {
    expect(await testFlatRateSource({ STORE_TEST_FLAT_RATE_CENTS: value }).quote(lines, address), String(value)).toBe('no_rates')
  }
  expect(await testFlatRateSource({ STORE_TEST_FLAT_RATE_CENTS: '1500', VERCEL_ENV: 'production', NODE_ENV: 'production' }).quote(lines, address)).toBe('no_rates')
  // production is both names (isProduction): VERCEL_ENV alone, a laptop with a pulled settings file, is not
  expect(testFlatRateCents({ STORE_TEST_FLAT_RATE_CENTS: '1500', VERCEL_ENV: 'production', NODE_ENV: 'development' })).toBe(1_500)
  // a preview is not production: the switch works there
  expect(testFlatRateCents({ STORE_TEST_FLAT_RATE_CENTS: '1500', VERCEL_ENV: 'preview' })).toBe(1_500)
})

test('the variable is read at each quote, so a server need not restart to see it change', async () => {
  const env: { [name: string]: string | undefined } = {}
  const source = testFlatRateSource(env)
  expect(await source.quote(lines, address)).toBe('no_rates')
  env.STORE_TEST_FLAT_RATE_CENTS = '700'
  expect(await source.quote(lines, address)).toEqual([{ kind: 'carrier', label: TEST_FLAT_RATE_LABEL, amountCents: 700 }])
})
