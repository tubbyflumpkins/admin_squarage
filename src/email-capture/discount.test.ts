import { makeCreateDiscountCode, newWelcomeCode, shopHost } from './discount'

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
