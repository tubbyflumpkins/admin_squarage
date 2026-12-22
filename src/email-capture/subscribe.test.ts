import { type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { UNREADABLE_BODY } from './request'
import { handleSubscribe, keyMatches, type SubscribeDeps } from './subscribe'

// A stand-in database (as in the settings tests): every query is recorded as the chain of calls that built it,
// and each one awaited takes the next queued result (an empty list when none is queued). A queued Error is thrown.
const fake = vi.hoisted(() => ({
  connected: true,
  results: [] as unknown[],
  calls: [] as { chain: string[]; args: unknown[][] }[],
}))
vi.mock('@/db', () => {
  type Call = { chain: string[]; args: unknown[][] }
  function chain(call: Call): unknown {
    return new Proxy(
      {},
      {
        get(_, prop) {
          if (prop === 'then') {
            const result = fake.results.length > 0 ? fake.results.shift() : []
            const settled = result instanceof Error ? Promise.reject(result) : Promise.resolve(result)
            return (resolve: (v: unknown) => void, reject: (e: unknown) => void) => settled.then(resolve, reject)
          }
          return (...args: unknown[]) => {
            call.chain.push(String(prop))
            call.args.push(args)
            return chain(call)
          }
        },
      },
    )
  }
  const db = new Proxy(
    {},
    {
      get(_, prop) {
        return (...args: unknown[]) => {
          const call: Call = { chain: [String(prop)], args: [args] }
          fake.calls.push(call)
          return chain(call)
        }
      },
    },
  )
  return {
    get db() {
      return fake.connected ? db : null
    },
  }
})

const KEY = 'test-capture-key'
const EMAIL = 'someone@squarage.test'
const CODE = 'WELCOME10-ABC123'
const NOW = new Date('2026-12-08T18:00:00.000Z')
const UA = 'Mozilla/5.0 test'

let ipCounter = 0
/** A fresh IP per test, so the module's rate limit never carries over between them. */
const freshIp = () => `203.0.113.${++ipCounter}`

function deps(overrides: Partial<SubscribeDeps> = {}) {
  return {
    createDiscountCode: vi.fn(async () => CODE as string | null),
    sendWelcomeEmail: vi.fn(async () => {}),
    now: () => NOW,
    ...overrides,
  }
}

function call(body: unknown, d = deps(), extra: { apiKey?: string | null; ip?: string } = {}) {
  return handleSubscribe({ body, apiKey: 'apiKey' in extra ? extra.apiKey! : KEY, ip: extra.ip ?? freshIp(), userAgent: UA }, d)
}

const writes = () => fake.calls.filter((c) => ['insert', 'update', 'delete', 'execute'].includes(c.chain[0]))
function written(at = 0): Record<string, unknown> {
  const c = writes()[at]
  const step = c.chain.findIndex((s) => s === 'values' || s === 'set')
  return c.args[step][0] as Record<string, unknown>
}

let logs: unknown[][] = []
beforeEach(() => {
  fake.connected = true
  fake.results = []
  fake.calls = []
  vi.stubEnv('EMAIL_CAPTURE_API_KEY', KEY)
  logs = []
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logs.push(args))
  }
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  // No log line ever carries an address, the key or a discount code
  const text = JSON.stringify(logs.map((args) => args.map((a) => (a instanceof Error ? `${a.message} ${String(a.cause)}` : a))))
  for (const secret of [EMAIL, KEY, CODE, 'someone', 'WELCOME10']) expect(text).not.toContain(secret)
})

const UNAUTHORIZED = { status: 401, body: { success: false, message: 'Unauthorized' } }

describe('1. the key', () => {
  test('a missing or wrong key is refused, and nothing is read, written or called', async () => {
    const d = deps()
    for (const apiKey of [null, '', 'wrong', `${KEY} `, KEY.slice(0, -1)]) {
      expect(await call({ email: EMAIL, consentMarketing: true }, d, { apiKey })).toEqual(UNAUTHORIZED)
    }
    expect(fake.calls).toEqual([])
    expect(d.createDiscountCode).not.toHaveBeenCalled()
    expect(d.sendWelcomeEmail).not.toHaveBeenCalled()
  })

  test('with the key unset or empty every request is refused: an absent header never equals an absent key', async () => {
    for (const value of [undefined, '']) {
      vi.stubEnv('EMAIL_CAPTURE_API_KEY', value)
      for (const apiKey of [null, '', 'undefined', KEY]) {
        expect(await call({ email: EMAIL, consentMarketing: true }, deps(), { apiKey })).toEqual(UNAUTHORIZED)
      }
    }
    expect(fake.calls).toEqual([])
  })

  test('keyMatches', () => {
    expect(keyMatches(KEY, KEY)).toBe(true)
    expect(keyMatches(null, undefined)).toBe(false)
    expect(keyMatches('', '')).toBe(false)
    expect(keyMatches(null, '')).toBe(false)
    expect(keyMatches('', undefined)).toBe(false)
    expect(keyMatches('a', 'b')).toBe(false)
    expect(keyMatches('abc', 'abcd')).toBe(false)
  })
})

describe('the body is read only after the key and the rate limit', () => {
  test('a reader handed in is never called for a refused key or a rate-limited IP, and is called once otherwise', async () => {
    const reader = vi.fn(async () => ({ email: 'nope', consentMarketing: true }))
    expect(await call(reader, deps(), { apiKey: null })).toEqual(UNAUTHORIZED)
    expect(await call(reader, deps(), { apiKey: 'wrong' })).toEqual(UNAUTHORIZED)
    expect(reader).not.toHaveBeenCalled()
    const ip = freshIp()
    for (let i = 0; i < 5; i++) await call({}, deps(), { ip })
    expect((await call(reader, deps(), { ip })).status).toBe(429)
    expect(reader).not.toHaveBeenCalled()
    expect((await call(reader)).status).toBe(400)
    expect(reader).toHaveBeenCalledTimes(1)
  })
})

describe('2. the rate limit', () => {
  test('five requests a minute per IP, the sixth refused, counted only once the key passes', async () => {
    const ip = freshIp()
    // Refused for the key: not counted
    for (let i = 0; i < 6; i++) await call({}, deps(), { ip, apiKey: 'wrong' })
    for (let i = 0; i < 5; i++) expect((await call({}, deps(), { ip })).status).toBe(400)
    expect(await call({ email: EMAIL, consentMarketing: true }, deps(), { ip })).toEqual({
      status: 429,
      body: { success: false, message: 'Too many requests. Please try again later.' },
    })
    expect(fake.calls).toEqual([])
    // Another IP is its own count
    expect((await call({}, deps())).status).toBe(400)
  })

  test('the window runs a minute from the first request', async () => {
    const ip = freshIp()
    const at = (ms: number) => deps({ now: () => new Date(NOW.getTime() + ms) })
    for (let i = 0; i < 5; i++) await call({}, at(i * 1000), { ip })
    expect((await call({}, at(60_000), { ip })).status).toBe(429)
    expect((await call({}, at(60_001), { ip })).status).toBe(400)
  })
})

describe('3. a bad body or an invalid email', () => {
  const required = { status: 400, body: { success: false, message: 'Email is required', errorCode: 'INVALID_EMAIL' } }

  test.each([
    ['not JSON, too large or unreadable', UNREADABLE_BODY],
    ['null', null],
    ['a string', 'someone@squarage.test'],
    ['a number', 42],
    ['an array', [EMAIL]],
    ['an empty object', {}],
    ['an email that is not a string', { email: 42, consentMarketing: true }],
    ['an empty email', { email: '', consentMarketing: true }],
  ])('%s is the bad-body answer, never a 500', async (_, body) => {
    expect(await call(body)).toEqual(required)
    expect(fake.calls).toEqual([])
  })

  test.each([
    ['a', 'Email address is too short or too long'],
    ['some one@squarage.test', 'Email address cannot contain spaces'],
    ['someone.squarage.test', 'Email address must contain exactly one @ symbol'],
    ['a@b@squarage.test', 'Email address must contain exactly one @ symbol'],
    ['@squarage.test', 'Invalid email format - local part is invalid'],
    ['.someone@squarage.test', 'Email address cannot start or end with a period'],
    ['some..one@squarage.test', 'Email address cannot contain consecutive periods'],
    ['someone@', 'Email address must have a domain'],
    ['someone@squarage', 'Email domain must contain at least one period'],
    ['someone@.squarage.test', 'Email domain cannot start or end with a period'],
    ['someone@squarage..test', 'Email domain cannot contain consecutive periods'],
    ['someone@squarage.t', 'Email domain must have a valid extension'],
    ['some<one@squarage.test', 'Invalid email format'],
  ])('%j: %s', async (email, message) => {
    expect(await call({ email, consentMarketing: true })).toEqual({ status: 400, body: { success: false, message, errorCode: 'INVALID_EMAIL' } })
    expect(fake.calls).toEqual([])
  })
})

describe('4. a disposable address', () => {
  test.each(['someone@mailinator.com', 'someone@example.com', 'spam@squarage.test', 'noreply@gmail.com'])('%s', async (email) => {
    expect(await call({ email, consentMarketing: true })).toEqual({
      status: 400,
      body: {
        success: false,
        message: 'Please use a permanent email address. Temporary or disposable emails are not accepted.',
        errorCode: 'DISPOSABLE_EMAIL',
      },
    })
    expect(fake.calls).toEqual([])
  })
})

describe('5. consent', () => {
  test.each([undefined, 'true', 1, null])('consentMarketing %j is refused', async (consentMarketing) => {
    expect(await call({ email: EMAIL, consentMarketing })).toEqual({ status: 400, body: { success: false, message: 'Marketing consent is required' } })
    expect(fake.calls).toEqual([])
  })
})

describe('6. no database', () => {
  test('answers the old connection error', async () => {
    fake.connected = false
    expect(await call({ email: EMAIL, consentMarketing: true })).toEqual({ status: 500, body: { success: false, message: 'Database connection error' } })
  })
})

describe('7, 8, 9. an existing subscriber', () => {
  test('consent turned on: the row is updated, no code is made and nothing is sent', async () => {
    fake.results = [[{ consentMarketing: false, discountCode: 'WELCOME10-OLD111' }]]
    const d = deps()
    const ip = freshIp()
    expect(await call({ email: ` ${EMAIL.toUpperCase()} `, consentMarketing: true }, d, { ip })).toEqual({
      status: 200,
      body: { success: true, message: "Welcome back! You've been resubscribed to our newsletter.", isExisting: true },
    })
    expect(writes()).toHaveLength(1)
    expect(writes()[0].chain[0]).toBe('update')
    expect(written()).toEqual({
      consentMarketing: true,
      consentTimestamp: NOW,
      source: 'popup',
      discountCode: 'WELCOME10-OLD111',
      ipAddress: ip,
      userAgent: UA,
      updatedAt: NOW,
    })
    expect(d.createDiscountCode).not.toHaveBeenCalled()
    expect(d.sendWelcomeEmail).not.toHaveBeenCalled()
  })

  test('a row stored with capitals or spaces (the old admin) is found and updated, never a second subscriber', async () => {
    fake.results = [[{ id: 'subscriber-old-1', consentMarketing: false, discountCode: 'WELCOME10-OLD111' }]]
    await call({ email: EMAIL, consentMarketing: true })
    const dialect = new PgDialect()
    const lookup = fake.calls[0]
    const found = dialect.sqlToQuery(lookup.args[lookup.chain.indexOf('where')][0] as SQL)
    // The lookup compares the stored address trimmed and lower-cased with the typed one, made the same way
    expect(found.sql).toBe('lower(btrim("email_subscribers"."email")) = $1')
    expect(found.params).toEqual([EMAIL])
    expect(writes().map((w) => w.chain[0])).toEqual(['update'])
  })

  test('two rows of one address (stored before addresses were matched without case): the oldest is the one read, and the update changes that row alone', async () => {
    fake.results = [[{ id: 'subscriber-old-1', consentMarketing: false, discountCode: 'WELCOME10-OLD111' }]]
    await call({ email: EMAIL, consentMarketing: true })
    const dialect = new PgDialect()
    const lookup = fake.calls[0]
    // A stated order, oldest first, and one row: which row answers is never the database's choice
    expect(lookup.chain).toEqual(['select', 'from', 'where', 'orderBy', 'limit'])
    expect(lookup.args[lookup.chain.indexOf('orderBy')].map((one) => dialect.sqlToQuery(one as SQL).sql)).toEqual(['"email_subscribers"."created_at" asc', '"email_subscribers"."id" asc'])
    expect(lookup.args[lookup.chain.indexOf('limit')]).toEqual([1])
    expect(Object.keys(lookup.args[0][0] as object)).toContain('id')
    // The update names the row it read by its id: never every row of that address
    const update = writes()[0]
    const where = dialect.sqlToQuery(update.args[update.chain.indexOf('where')][0] as SQL)
    expect(where.sql).toBe('"email_subscribers"."id" = $1')
    expect(where.params).toEqual(['subscriber-old-1'])
  })

  test("consent turned off: unsubscribed, the timestamp cleared, the body's code and source kept", async () => {
    fake.results = [[{ consentMarketing: true, discountCode: 'WELCOME10-OLD111' }]]
    expect(await call({ email: EMAIL, consentMarketing: false, source: ' Footer ', discountCode: ' mine ' })).toEqual({
      status: 200,
      body: { success: true, message: "You've been unsubscribed from our newsletter.", isExisting: true },
    })
    expect(written()).toMatchObject({ consentMarketing: false, consentTimestamp: null, source: 'footer', discountCode: 'MINE' })
  })

  test('a row that holds a Stripe promotion code keeps its code: the body\'s code never takes its place, either way the consent turns', async () => {
    for (const consentMarketing of [true, false]) {
      fake.calls = []
      fake.results = [[{ consentMarketing: !consentMarketing, discountCode: 'WELCOME10-STRIPE', stripePromotionCodeId: 'promo_unitHeld1' }]]
      const answer = await call({ email: EMAIL, consentMarketing, discountCode: ' mine ' })
      expect(answer.body).toMatchObject({ success: true, isExisting: true })
      expect(written()).toMatchObject({ consentMarketing, discountCode: 'WELCOME10-STRIPE' })
      // The promotion code's id is never written here: it stays beside the code it names
      expect(written()).not.toHaveProperty('stripePromotionCodeId')
    }
  })

  test('the lookup reads whether the row holds a promotion code; a row that holds none takes the body\'s code as before', async () => {
    fake.results = [[{ consentMarketing: true, discountCode: 'WELCOME10-OLD111', stripePromotionCodeId: null }]]
    await call({ email: EMAIL, consentMarketing: false, discountCode: ' mine ' })
    expect(Object.keys(fake.calls[0].args[0][0] as object)).toContain('stripePromotionCodeId')
    expect(written()).toMatchObject({ discountCode: 'MINE' })
  })

  test('consent unchanged: the stored code is answered, nothing is written', async () => {
    fake.results = [[{ consentMarketing: true, discountCode: 'WELCOME10-OLD111' }]]
    expect(await call({ email: EMAIL, consentMarketing: true })).toEqual({
      status: 200,
      body: { success: true, message: "You're already subscribed! Thanks for your continued interest.", isExisting: true, discountCode: 'WELCOME10-OLD111' },
    })
    expect(writes()).toEqual([])
  })

  test('consent unchanged and no stored code: no discountCode key at all', async () => {
    fake.results = [[{ consentMarketing: false, discountCode: null }]]
    const answer = await call({ email: EMAIL, consentMarketing: false })
    expect(answer).toEqual({ status: 200, body: { success: true, message: "You're already subscribed! Thanks for your continued interest.", isExisting: true } })
    expect('discountCode' in answer.body).toBe(false)
    // An empty stored code is dropped too (the old route's `|| undefined`)
    fake.results = [[{ consentMarketing: false, discountCode: '' }]]
    expect('discountCode' in (await call({ email: EMAIL, consentMarketing: false })).body).toBe(false)
  })
})

describe('10, 11, 12. a new subscriber', () => {
  test('consenting: a code is made, the row saved, then one welcome email', async () => {
    let writesWhenSent = -1
    const d = deps({ sendWelcomeEmail: vi.fn(async () => void (writesWhenSent = writes().length)) })
    const ip = freshIp()
    expect(await call({ email: ` ${EMAIL.toUpperCase()} `, consentMarketing: true }, d, { ip })).toEqual({
      status: 200,
      body: { success: true, message: 'Successfully subscribed to newsletter', discountCode: CODE },
    })
    expect(d.createDiscountCode).toHaveBeenCalledExactlyOnceWith(EMAIL)
    expect(writes()).toHaveLength(1)
    expect(writes()[0].chain[0]).toBe('insert')
    const row = written()
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(row).toEqual({
      id: row.id,
      email: EMAIL,
      source: 'popup',
      discountCode: CODE,
      consentMarketing: true,
      consentTimestamp: NOW,
      ipAddress: ip,
      userAgent: UA,
      createdAt: NOW,
      updatedAt: NOW,
    })
    expect(d.sendWelcomeEmail).toHaveBeenCalledExactlyOnceWith(EMAIL, CODE)
    expect(writesWhenSent).toBe(1)
  })

  test.each([
    ['no code', async () => null],
    ['Shopify throwing', async () => Promise.reject(new Error(`Shopify said no for ${EMAIL}`))],
  ])('consenting, %s: PENDING is stored, no code answered, no email', async (_, createDiscountCode) => {
    const d = deps({ createDiscountCode: vi.fn(createDiscountCode) })
    const answer = await call({ email: EMAIL, consentMarketing: true, discountCode: 'mine' }, d)
    expect(answer).toEqual({ status: 200, body: { success: true, message: 'Successfully subscribed to newsletter' } })
    expect('discountCode' in answer.body).toBe(false)
    expect(written()).toMatchObject({ discountCode: 'PENDING', consentMarketing: true })
    expect(d.sendWelcomeEmail).not.toHaveBeenCalled()
  })

  test("not consenting: no code made, no email; the body's own code stored and answered, as before", async () => {
    const d = deps()
    expect(await call({ email: EMAIL, consentMarketing: false, discountCode: ' mine ', source: 'x'.repeat(80) }, d)).toEqual({
      status: 200,
      body: { success: true, message: 'Successfully subscribed to newsletter', discountCode: 'MINE' },
    })
    expect(written()).toMatchObject({ discountCode: 'MINE', consentMarketing: false, consentTimestamp: null, source: 'x'.repeat(50) })
    expect(d.createDiscountCode).not.toHaveBeenCalled()
    expect(d.sendWelcomeEmail).not.toHaveBeenCalled()
  })

  test('not consenting and no code: discountCode null, answered as the old route answers it', async () => {
    const answer = await call({ email: EMAIL, consentMarketing: false })
    expect(answer).toEqual({ status: 200, body: { success: true, message: 'Successfully subscribed to newsletter', discountCode: null } })
    expect(JSON.stringify(answer.body)).toBe('{"success":true,"message":"Successfully subscribed to newsletter","discountCode":null}')
    expect(written()).toMatchObject({ discountCode: null })
  })

  test("not consenting, the body's code blank: discountCode '' stored and answered", async () => {
    const answer = await call({ email: EMAIL, consentMarketing: false, discountCode: '   ', source: '' })
    expect(answer).toEqual({ status: 200, body: { success: true, message: 'Successfully subscribed to newsletter', discountCode: '' } })
    expect(written()).toMatchObject({ discountCode: '', source: '' })
  })

  test('a NUL in source or discountCode is dropped, so Postgres never refuses the row', async () => {
    await call({ email: EMAIL, consentMarketing: false, source: 'pop\u0000up', discountCode: 'a\u0000b' })
    expect(written()).toMatchObject({ source: 'popup', discountCode: 'AB' })
  })

  test('a welcome email that fails is logged without the address and does not change the answer', async () => {
    const d = deps({ sendWelcomeEmail: vi.fn(async () => Promise.reject(new Error(`bounced ${EMAIL}`))) })
    expect(await call({ email: EMAIL, consentMarketing: true }, d)).toEqual({
      status: 200,
      body: { success: true, message: 'Successfully subscribed to newsletter', discountCode: CODE },
    })
  })
})

describe('13, 14. failures', () => {
  test('the unique index refusing the insert (a race) is 409', async () => {
    fake.results = [[], Object.assign(new Error(`Failed query: insert into "email_subscribers" params: ${EMAIL}`), { cause: { code: '23505' } })]
    expect(await call({ email: EMAIL, consentMarketing: false })).toEqual({ status: 409, body: { success: false, message: 'Email already exists' } })
  })

  test('the same 409 when the error itself carries the code', async () => {
    fake.results = [[], Object.assign(new Error('duplicate key'), { code: '23505' })]
    expect((await call({ email: EMAIL, consentMarketing: false })).status).toBe(409)
  })

  test("any other failure is 500, even when its message says 'unique'", async () => {
    fake.results = [new Error(`connection to db.example failed for ${EMAIL}`)]
    expect(await call({ email: EMAIL, consentMarketing: true })).toEqual({ status: 500, body: { success: false, message: 'Internal server error' } })
    fake.results = [[], new Error('unique-looking message, no code')]
    expect((await call({ email: EMAIL, consentMarketing: false })).status).toBe(500)
  })
})

// Stripe codes (DISCOUNT_CODES=stripe): the route hands in createStripeCode too, and it is used in place of the
// Shopify maker. Every test above runs without it and is as it was: with the setting unset nothing changed.
describe('a new subscriber with Stripe codes', () => {
  const PROMOTION = 'promo_unit0001'
  const stripeDeps = (createStripeCode: SubscribeDeps['createStripeCode'] = vi.fn(async () => ({ code: CODE, promotionCodeId: PROMOTION }))) => ({ ...deps(), createStripeCode })

  test('consenting: one code made for the row about to be saved, by its id alone; the promotion code\'s id stored beside the code; then one welcome email', async () => {
    const d = stripeDeps()
    expect(await call({ email: EMAIL, consentMarketing: true }, d)).toEqual({ status: 200, body: { success: true, message: 'Successfully subscribed to newsletter', discountCode: CODE } })
    const row = written()
    expect(row.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
    // The id, and nothing else: the email never goes to the maker
    expect(d.createStripeCode).toHaveBeenCalledExactlyOnceWith(row.id)
    expect(d.createDiscountCode).not.toHaveBeenCalled()
    expect(row).toMatchObject({ email: EMAIL, discountCode: CODE, stripePromotionCodeId: PROMOTION, consentMarketing: true })
    // A code made at Stripe is mailed with its link's code in the fragment (welcomeEmail.ts)
    expect(d.sendWelcomeEmail).toHaveBeenCalledExactlyOnceWith(EMAIL, CODE, 'fragment')
  })

  test('a Shopify code (createStripeCode not handed in) is mailed by the call it always was: two arguments, so the link is the query it always was', async () => {
    const d = deps()
    await call({ email: EMAIL, consentMarketing: true }, d)
    expect(vi.mocked(d.sendWelcomeEmail).mock.calls).toEqual([[EMAIL, CODE]])
  })

  test.each([
    ['no code', async () => null],
    ['Stripe throwing', async () => Promise.reject(new Error(`Stripe said no for ${EMAIL}`))],
    ['a code with no text', async () => ({ code: '', promotionCodeId: PROMOTION })],
  ])('consenting, %s: PENDING is stored with no promotion code id, no code answered, no email, and Shopify is not asked instead', async (_, createStripeCode) => {
    const d = stripeDeps(vi.fn(createStripeCode))
    const answer = await call({ email: EMAIL, consentMarketing: true, discountCode: 'mine' }, d)
    expect(answer).toEqual({ status: 200, body: { success: true, message: 'Successfully subscribed to newsletter' } })
    expect(written()).toMatchObject({ discountCode: 'PENDING', consentMarketing: true })
    expect(written()).not.toHaveProperty('stripePromotionCodeId')
    expect(d.createDiscountCode).not.toHaveBeenCalled()
    expect(d.sendWelcomeEmail).not.toHaveBeenCalled()
  })

  // The body's own `discountCode` is the old route's field (the website sends none). With Stripe codes it is not read at all
  test('the body\'s code is not read: a new subscriber who does not consent is stored with no code, and none is answered', async () => {
    const d = stripeDeps()
    expect(await call({ email: EMAIL, consentMarketing: false, discountCode: ' mine ' }, d)).toEqual({
      status: 200,
      body: { success: true, message: 'Successfully subscribed to newsletter', discountCode: null },
    })
    expect(written()).toMatchObject({ discountCode: null, consentMarketing: false })
    expect(JSON.stringify(written())).not.toContain('MINE')
  })

  test('the body\'s code is not read: a consent change keeps the stored code, on a row with no promotion code id too (an old Shopify code, PENDING)', async () => {
    for (const stored of ['WELCOME10-OLD111', 'PENDING', null]) {
      fake.calls = []
      fake.results = [[{ id: 'subscriber-old-1', consentMarketing: true, discountCode: stored, stripePromotionCodeId: null }]]
      await call({ email: EMAIL, consentMarketing: false, discountCode: ' mine ' }, stripeDeps())
      expect(written()).toMatchObject({ consentMarketing: false, discountCode: stored })
    }
  })

  test('not consenting, or already subscribed: no code is made at all', async () => {
    const d = stripeDeps()
    await call({ email: EMAIL, consentMarketing: false }, d)
    expect(written()).not.toHaveProperty('stripePromotionCodeId')
    fake.results = [[{ consentMarketing: true, discountCode: 'PENDING' }]]
    // A PENDING subscriber is left alone: no code is made for them later
    expect((await call({ email: EMAIL, consentMarketing: true }, d)).body).toMatchObject({ isExisting: true })
    expect(d.createStripeCode).not.toHaveBeenCalled()
    expect(d.createDiscountCode).not.toHaveBeenCalled()
  })
})
