import { fakePromotionCodes } from '@/store/checkoutFakes'
import { createDiscountCode, discountCodesKind, discountDeps, makeCreateDiscountCode, makeCreateStripeCode, newWelcomeCode, shopHost, welcomeLinkOf } from './discount'

const EMAIL = 'someone@squarage.test'
const TOKEN = 'fake-admin-token'
const NOW = new Date('2026-12-08T18:00:00.000Z')
const env = { SHOPIFY_SHOP_DOMAIN: 'shop.fake.test', SHOPIFY_ADMIN_ACCESS_TOKEN: TOKEN }

/** Shopify's answer for a code made: the code it was asked for, or another. */
const made = (code: string) => ({ data: { discountCodeBasicCreate: { codeDiscountNode: { codeDiscount: { codes: { nodes: [{ code }] } } }, userErrors: [] } } })
const refused = (code: string) => ({ data: { discountCodeBasicCreate: { codeDiscountNode: null, userErrors: [{ field: ['code'], message: `no ${EMAIL}`, code }] } } })

function setup(answers: (unknown | Error)[], codes = ['WELCOME10-AAAAAA', 'WELCOME10-BBBBBB', 'WELCOME10-CCCCCC', 'WELCOME10-DDDDDD']) {
  const queue = [...codes]
  const fetch = vi.fn(async () => {
    const next = answers.shift()
    if (next instanceof Error) throw next
    if (typeof next === 'number') return new Response('nope', { status: next })
    return Response.json(next)
  })
  const create = makeCreateDiscountCode({ fetch: fetch as unknown as typeof globalThis.fetch, env, now: () => NOW, newCode: () => queue.shift()! })
  return { fetch, create }
}

let logs: string = ''
beforeEach(() => {
  logs = ''
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a: unknown[]) => void (logs += JSON.stringify(a)))
})
afterEach(() => {
  vi.restoreAllMocks()
  for (const secret of [EMAIL, TOKEN, 'WELCOME10']) expect(logs).not.toContain(secret)
})

test("the old admin's request: 10% off everything, once per customer, 30 days, the token in its header", async () => {
  const { fetch, create } = setup([made('WELCOME10-AAAAAA')])
  expect(await create(EMAIL)).toBe('WELCOME10-AAAAAA')
  const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
  expect(url).toBe('https://shop.fake.test/admin/api/2024-10/graphql.json')
  expect(init.method).toBe('POST')
  expect((init.headers as Record<string, string>)['X-Shopify-Access-Token']).toBe(TOKEN)
  const body = JSON.parse(init.body as string)
  expect(body.query).toContain('discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount)')
  expect(body.variables).toEqual({
    basicCodeDiscount: {
      title: `Welcome discount for ${EMAIL}`,
      code: 'WELCOME10-AAAAAA',
      startsAt: '2026-12-08T18:00:00.000Z',
      endsAt: '2027-01-07T18:00:00.000Z',
      appliesOncePerCustomer: true,
      customerGets: { value: { percentage: 0.1 }, items: { all: true } },
      customerSelection: { all: true },
    },
  })
})

test('a code already taken is tried again with a new one, three tries in all', async () => {
  const ok = setup([refused('TAKEN'), made('WELCOME10-BBBBBB')])
  expect(await ok.create(EMAIL)).toBe('WELCOME10-BBBBBB')
  expect(ok.fetch).toHaveBeenCalledTimes(2)
  const never = setup([refused('TAKEN'), refused('TAKEN'), refused('TAKEN'), refused('TAKEN')])
  expect(await never.create(EMAIL)).toBeNull()
  expect(never.fetch).toHaveBeenCalledTimes(3)
})

test.each([
  ['another refusal', [refused('INVALID')]],
  ['GraphQL errors', [{ errors: [{ message: `Access denied for ${EMAIL}` }] }]],
  ['an HTTP error', [500]],
  ['a network error', [new Error(`connect failed to shop.fake.test with ${TOKEN}`)]],
  ['a different code made', [made('WELCOME10-ZZZZZZ')]],
  ['an empty answer', [{}]],
  ['a JSON null answer', [null]],
  ['userErrors that is not a list', [{ data: { discountCodeBasicCreate: { userErrors: 'TAKEN' } } }]],
])('%s is null, never a throw', async (_, answers) => {
  expect(await setup(answers).create(EMAIL)).toBeNull()
})

test('no credentials: null, and Shopify is never called', async () => {
  for (const partial of [{}, { SHOPIFY_SHOP_DOMAIN: 'shop.fake.test' }, { SHOPIFY_ADMIN_ACCESS_TOKEN: TOKEN }, { SHOPIFY_SHOP_DOMAIN: 'not a host', SHOPIFY_ADMIN_ACCESS_TOKEN: TOKEN }]) {
    const fetch = vi.fn()
    const create = makeCreateDiscountCode({ fetch, env: partial, now: () => NOW })
    expect(await create(EMAIL)).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  }
})

test('shopHost', () => {
  expect(shopHost('shop.fake.test')).toBe('shop.fake.test')
  expect(shopHost(' https://shop.fake.test/ ')).toBe('shop.fake.test')
  expect(shopHost(undefined)).toBeNull()
  expect(shopHost('shop.fake.test/admin')).toBeNull()
  expect(shopHost('evil.test@shop.fake.test')).toBeNull()
  expect(shopHost('localhost')).toBeNull()
})

test('a new code is WELCOME10- and six letters or digits', () => {
  for (let i = 0; i < 50; i++) expect(newWelcomeCode()).toMatch(/^WELCOME10-[A-Z0-9]{6}$/)
})

describe('the deadline: 15 seconds for all tries together', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  /** A Shopify that never answers; it stops only when the request is aborted. */
  const hanging = (honourSignal: boolean) =>
    vi.fn((_url: string, init: RequestInit) => new Promise<Response>((_, reject) => {
      if (honourSignal) init.signal?.addEventListener('abort', () => reject(init.signal!.reason))
    }))

  test.each([true, false])('no answer is null at 15 s, the request aborted (a fetch that ignores its signal too: %s)', async (honour) => {
    const fetch = hanging(honour)
    const create = makeCreateDiscountCode({ fetch: fetch as unknown as typeof globalThis.fetch, env, now: () => NOW })
    let settled: string | null | undefined
    void create(EMAIL).then((v) => (settled = v))
    await vi.advanceTimersByTimeAsync(14_999)
    expect(settled).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(settled).toBeNull()
    expect((fetch.mock.calls[0][1] as RequestInit).signal?.aborted).toBe(true)
    expect(logs).toContain('no answer in time')
  })

  test('taken codes that each answer slowly still end at 15 s in all', async () => {
    let calls = 0
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      calls++
      await new Promise((resolve, reject) => {
        const t = setTimeout(resolve, 6_000)
        init.signal?.addEventListener('abort', () => (clearTimeout(t), reject(init.signal!.reason)))
      })
      return Response.json(refused('TAKEN'))
    })
    const create = makeCreateDiscountCode({ fetch: fetch as unknown as typeof globalThis.fetch, env, now: () => NOW })
    let settled: string | null | undefined
    void create(EMAIL).then((v) => (settled = v))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(settled).toBeNull()
    expect(calls).toBe(3)
  })
})

// Stripe codes (DISCOUNT_CODES=stripe): one promotion code per subscriber under one coupon. Everything above this
// line is the Shopify path, and none of it changed when this was added: that is the proof it is as it was.
describe('DISCOUNT_CODES: which kind of code a new subscriber gets', () => {
  test('shopify unless it is exactly stripe', () => {
    expect(discountCodesKind({})).toBe('shopify')
    for (const value of ['', '  ', 'shopify', 'Shopify', 'STRIPE', 'Stripe', 'stripe!', 'true', '1']) expect(discountCodesKind({ DISCOUNT_CODES: value })).toBe('shopify')
    expect(discountCodesKind({ DISCOUNT_CODES: 'stripe' })).toBe('stripe')
    expect(discountCodesKind({ DISCOUNT_CODES: ' stripe\n' })).toBe('stripe')
    // The form of the welcome email's link a code made now would be mailed with: what the Emails tab's sample shows
    expect(welcomeLinkOf({})).toBe('query')
    expect(welcomeLinkOf({ DISCOUNT_CODES: 'shopify' })).toBe('query')
    expect(welcomeLinkOf({ DISCOUNT_CODES: 'STRIPE' })).toBe('query')
    expect(welcomeLinkOf({ DISCOUNT_CODES: ' stripe\n' })).toBe('fragment')
  })

  test('unset: the route is handed the Shopify maker alone, the very function it always had, and nothing that could ask Stripe', () => {
    for (const env of [{}, { DISCOUNT_CODES: 'shopify' }, { STRIPE_SECRET_KEY: 'sk_test_unit', STRIPE_WELCOME_COUPON: 'unit-welcome-10' }]) {
      const deps = discountDeps(env)
      expect(Object.keys(deps)).toEqual(['createDiscountCode'])
      expect(deps.createDiscountCode).toBe(createDiscountCode)
    }
  })

  test('stripe: the Stripe maker is handed over too (the subscribe call then uses it in place of the Shopify one)', () => {
    const deps = discountDeps({ DISCOUNT_CODES: 'stripe' })
    expect(Object.keys(deps).sort()).toEqual(['createDiscountCode', 'createStripeCode'])
    expect(deps.createDiscountCode).toBe(createDiscountCode)
  })
})

describe('a Stripe welcome code', () => {
  const ROW = 'subscriber-row-0001'
  const COUPON = 'fake-welcome-10'

  function stripeSetup(codes = ['WELCOME10-AAAAAA', 'WELCOME10-BBBBBB', 'WELCOME10-CCCCCC', 'WELCOME10-DDDDDD'], over: { coupon?: string | null; none?: boolean } = {}) {
    const queue = [...codes]
    const stripe = fakePromotionCodes([COUPON])
    const create = makeCreateStripeCode({ codes: () => (over.none ? null : stripe.codes), coupon: () => (over.coupon === undefined ? COUPON : over.coupon), now: () => NOW, newCode: () => queue.shift()! })
    return { stripe, create }
  }

  test('one code under the coupon: WELCOME10 and six, 30 days from now, no limit on its uses, the subscriber row\'s id and nothing else of theirs; the promotion code\'s id comes back beside the code', async () => {
    const { stripe, create } = stripeSetup()
    expect(await create(ROW)).toEqual({ code: 'WELCOME10-AAAAAA', promotionCodeId: 'promo_fake1' })
    expect(stripe.calls).toEqual([{ code: 'WELCOME10-AAAAAA', coupon: COUPON, expiresAt: new Date('2027-01-07T18:00:00.000Z'), subscriberId: ROW }])
    expect(stripe.calls[0]).not.toHaveProperty('maxRedemptions')
    // The email is not an argument at all: nothing of it can reach Stripe
    expect(create.length).toBe(1)
    expect(logs).toBe('')
  })

  test('a code already taken is tried again with a new one, three tries in all', async () => {
    const ok = stripeSetup()
    ok.stripe.hold('welcome10-aaaaaa')
    expect(await ok.create(ROW)).toEqual({ code: 'WELCOME10-BBBBBB', promotionCodeId: 'promo_fake2' })
    expect(ok.stripe.calls.map((call) => call.code)).toEqual(['WELCOME10-AAAAAA', 'WELCOME10-BBBBBB'])
    const never = stripeSetup()
    const taken = { kind: 'taken' as const, why: 'StripeInvalidRequestError (type invalid_request_error, HTTP 400)' }
    never.stripe.next.push(taken, taken, taken, taken)
    expect(await never.create(ROW)).toBeNull()
    expect(never.stripe.calls).toHaveLength(3)
    expect(never.stripe.made).toEqual([])
    // Each try says the refusal's kind, so a run of them can be told from a taken text
    expect(logs).toContain('Stripe discount: refused (the text may be taken: StripeInvalidRequestError (type invalid_request_error, HTTP 400))')
  })

  test('a refusal that names what is wrong (a 400 with a code or a param) is one try, and its kind is logged', async () => {
    const { stripe, create } = stripeSetup()
    stripe.next.push({ kind: 'refused', why: 'StripeInvalidRequestError (type invalid_request_error, code coupon_expired, HTTP 400)' })
    expect(await create(ROW)).toBeNull()
    expect(stripe.calls).toHaveLength(1)
    expect(logs).toContain('Stripe discount: refused (StripeInvalidRequestError (type invalid_request_error, code coupon_expired, HTTP 400))')
  })

  test('a refusal is null after one try, never a throw; so is Stripe failing (its message quoting what was sent is never logged)', async () => {
    const refused = stripeSetup()
    refused.stripe.next.push({ kind: 'refused', why: 'StripeInvalidRequestError (type invalid_request_error, param expires_at, HTTP 400)' })
    expect(await refused.create(ROW)).toBeNull()
    expect(refused.stripe.calls).toHaveLength(1)
    expect(logs).toContain('refused (StripeInvalidRequestError (type invalid_request_error, param expires_at, HTTP 400))')
    logs = ''
    const failing = stripeSetup()
    failing.stripe.next.push(Object.assign(new Error(`No such thing for ${EMAIL}: WELCOME10-AAAAAA`), { name: 'StripeAPIError', type: 'StripeAPIError', rawType: 'api_error', statusCode: 500 }))
    expect(await failing.create(ROW)).toBeNull()
    expect(failing.stripe.calls).toHaveLength(1)
    expect(logs).toContain('the request failed (StripeAPIError (type api_error, HTTP 500))')
  })

  test('a coupon Stripe does not know is a refusal: null', async () => {
    const { stripe, create } = stripeSetup(undefined, { coupon: 'some-other-coupon' })
    expect(await create(ROW)).toBeNull()
    expect(stripe.made).toEqual([])
  })

  test('no coupon set, or no Stripe key: null, and Stripe is never asked', async () => {
    const noCoupon = stripeSetup(undefined, { coupon: null })
    expect(await noCoupon.create(ROW)).toBeNull()
    expect(noCoupon.stripe.calls).toEqual([])
    expect(logs).toContain('no coupon is set')
    const noKey = stripeSetup(undefined, { none: true })
    expect(await noKey.create(ROW)).toBeNull()
    expect(noKey.stripe.calls).toEqual([])
    expect(logs).toContain('not configured')
  })

  test('the key guard throwing (a live key outside production) is null too', async () => {
    const create = makeCreateStripeCode({ codes: () => ({ createPromotionCode: async () => Promise.reject(new Error('Only a Stripe test key is used outside production.')) }), coupon: () => COUPON, now: () => NOW })
    expect(await create(ROW)).toBeNull()
  })

  test('an answer that is another code than the one asked for is not mailed: null', async () => {
    const { stripe, create } = stripeSetup()
    stripe.next.push({ kind: 'made', id: 'promo_fake9', code: 'WELCOME10-ZZZZZZ' })
    expect(await create(ROW)).toBeNull()
  })

  describe('the deadline: 15 seconds for all tries together', () => {
    beforeEach(() => vi.useFakeTimers())
    afterEach(() => vi.useRealTimers())

    test('no answer is null at 15 s', async () => {
      const calls: unknown[] = []
      const create = makeCreateStripeCode({ codes: () => ({ createPromotionCode: (request) => (calls.push(request), new Promise(() => {})) }), coupon: () => COUPON, now: () => NOW })
      let settled: unknown
      void create(ROW).then((v) => (settled = v))
      await vi.advanceTimersByTimeAsync(14_999)
      expect(settled).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toBeNull()
      expect(calls).toHaveLength(1)
      expect(logs).toContain('no answer in time')
    })

    test('taken codes that each answer slowly end at 15 s in all, and no try is begun after it', async () => {
      let calls = 0
      const create = makeCreateStripeCode({
        codes: () => ({ createPromotionCode: async () => (calls++, await new Promise((resolve) => setTimeout(resolve, 8_000)), { kind: 'taken' as const, why: 'invented' }) }),
        coupon: () => COUPON,
        now: () => NOW,
      })
      let settled: unknown
      void create(ROW).then((v) => (settled = v))
      await vi.advanceTimersByTimeAsync(15_000)
      expect(settled).toBeNull()
      expect(calls).toBe(2)
      // The second try answers at 16 s: the deadline has passed, so a third is never begun
      await vi.advanceTimersByTimeAsync(10_000)
      expect(calls).toBe(2)
    })
  })
})
