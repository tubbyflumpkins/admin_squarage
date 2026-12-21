// @vitest-environment node
import { clientOptions } from '@/payments/stripe'
import { fakePromotionCodes } from '@/store/checkoutFakes'
import { importSummary, keyRule, planImport, planSummary, runImport, stripeEnvFor, type KeyFacts, type SubscriberRow } from './importWelcomeCodes'
import { RunnerError } from './migrations'

// The one-time import of welcome codes already mailed (scripts/import-welcome-codes.ts): the rule for which rows
// get a Stripe code, the run against a stand-in Stripe, and the key guard. Ids, codes and dates are invented.

const NOW = new Date('2026-12-20T12:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const ago = (days: number) => new Date(NOW.getTime() - days * DAY)
const row = (over: Partial<SubscriberRow> = {}): SubscriberRow => ({ id: 'sub-1', code: 'WELCOME10-AAAAAA', createdAt: ago(10), promotionCodeId: null, ...over })

describe('which rows get a Stripe code', () => {
  test('a welcome code of the last 30 days with no Stripe code yet: the same text, ending when the mailed one does (30 days from the row)', () => {
    const plan = planImport([row()], NOW)
    expect(plan.toMake).toEqual([{ id: 'sub-1', code: 'WELCOME10-AAAAAA', expiresAt: new Date(ago(10).getTime() + 30 * DAY) }])
    expect(plan.counts).toEqual({ rows: 1, toMake: 1, held: 0, expired: 0, other: 0 })
    // 20 days are left of it
    expect((plan.toMake[0].expiresAt.getTime() - NOW.getTime()) / DAY).toBe(20)
  })

  test('a row that already holds a Stripe code is left alone: running twice makes nothing twice', () => {
    expect(planImport([row({ promotionCodeId: 'promo_invented1' })], NOW)).toMatchObject({ toMake: [], counts: { held: 1, toMake: 0 } })
  })

  test('a code that has ended, or ends within five minutes, is not made: Stripe takes only an expiry ahead', () => {
    const plan = planImport([row({ createdAt: ago(31) }), row({ createdAt: ago(30) }), row({ createdAt: new Date(ago(30).getTime() + 4 * 60 * 1000) }), row({ id: 'sub-live', createdAt: new Date(ago(30).getTime() + 6 * 60 * 1000) })], NOW)
    expect(plan.toMake.map((one) => one.id)).toEqual(['sub-live'])
    expect(plan.counts).toMatchObject({ expired: 3, toMake: 1 })
  })

  test('PENDING, no code, a code the body gave, or one in another shape is not a welcome code: left alone', () => {
    const others = ['PENDING', null, '', 'MINE', 'welcome10-aaaaaa', 'WELCOME10-AAAAA', 'WELCOME10-AAAAAAA', 'WELCOME10-AAA AAA', ' WELCOME10-AAAAAA']
    const plan = planImport(others.map((code, i) => row({ id: `sub-${i}`, code })), NOW)
    expect(plan.toMake).toEqual([])
    expect(plan.counts).toMatchObject({ rows: others.length, other: others.length })
  })

  test('a row whose date cannot be read is not made', () => {
    expect(planImport([row({ createdAt: new Date('nope') })], NOW).counts).toMatchObject({ toMake: 0, other: 1 })
  })

  test('the dry run says counts only: never an id, a code or an address', () => {
    const plan = planImport([row(), row({ id: 'sub-2', code: 'WELCOME10-BBBBBB', promotionCodeId: 'promo_invented1' }), row({ id: 'sub-3', code: 'PENDING' }), row({ id: 'sub-4', code: 'WELCOME10-CCCCCC', createdAt: ago(40) })], NOW)
    const said = planSummary(plan).join('\n')
    expect(planSummary(plan)).toEqual([
      'Subscribers read: 4.',
      'To make in Stripe: 1 (a welcome code of the last 30 days with no Stripe code).',
      'Already hold a Stripe code: 1.',
      'Welcome codes that have ended: 1.',
      'No welcome code (PENDING, none, or another code): 1.',
    ])
    for (const secret of ['sub-', 'WELCOME10', 'AAAAAA', 'promo_', '@']) expect(said).not.toContain(secret)
  })
})

describe('the run, against a stand-in Stripe', () => {
  const COUPON = 'fake-welcome-10'
  function setup(rows: SubscriberRow[]) {
    const stripe = fakePromotionCodes([COUPON])
    const kept: [string, string, string][] = []
    const deps = { codes: stripe.codes, coupon: COUPON, keep: vi.fn(async (id: string, code: string, promotionCodeId: string) => (kept.push([id, code, promotionCodeId]), true)) }
    return { stripe, kept, deps, plan: planImport(rows, NOW) }
  }
  const THREE = [row(), row({ id: 'sub-2', code: 'WELCOME10-BBBBBB', createdAt: ago(1) }), row({ id: 'sub-3', code: 'WELCOME10-CCCCCC', createdAt: ago(29) })]

  test('each code is made with its own text, no limit on its uses, its own days left, and the row\'s id as its only metadata; the promotion code\'s id is kept on the row', async () => {
    const { stripe, kept, deps, plan } = setup(THREE)
    const counts = await runImport(plan.toMake, deps)
    expect(counts).toEqual({ made: 3, kept: 0, takenByOther: 0, notKept: 0, left: 0, stopped: null })
    expect(stripe.calls).toEqual([
      { code: 'WELCOME10-AAAAAA', coupon: COUPON, expiresAt: new Date(ago(10).getTime() + 30 * DAY), subscriberId: 'sub-1' },
      { code: 'WELCOME10-BBBBBB', coupon: COUPON, expiresAt: new Date(ago(1).getTime() + 30 * DAY), subscriberId: 'sub-2' },
      { code: 'WELCOME10-CCCCCC', coupon: COUPON, expiresAt: new Date(ago(29).getTime() + 30 * DAY), subscriberId: 'sub-3' },
    ])
    expect(kept).toEqual([['sub-1', 'WELCOME10-AAAAAA', 'promo_fake1'], ['sub-2', 'WELCOME10-BBBBBB', 'promo_fake2'], ['sub-3', 'WELCOME10-CCCCCC', 'promo_fake3']])
  })

  test('a text Stripe holds active for another subscriber, or for none (made by hand), is counted as taken by another and left: nothing is kept for it, and the rest go on', async () => {
    const { stripe, kept, deps, plan } = setup(THREE)
    stripe.hold('WELCOME10-BBBBBB', 'some-other-row')
    stripe.hold('welcome10-cccccc')
    expect(await runImport(plan.toMake, deps)).toEqual({ made: 1, kept: 0, takenByOther: 2, notKept: 0, left: 0, stopped: null })
    expect(kept.map(([id]) => id)).toEqual(['sub-1'])
    expect(stripe.finds).toEqual(['WELCOME10-BBBBBB', 'WELCOME10-CCCCCC'])
  })

  // The run must converge: whatever went wrong, a second run ends with every row holding its id or counted for a reason
  describe('a second run after a failure', () => {
    /** The rows as the database holds them after a run: a kept id is on its row. */
    const after = (rows: SubscriberRow[], kept: [string, string, string][]) => rows.map((one) => ({ ...one, promotionCodeId: kept.find(([id]) => id === one.id)?.[2] ?? one.promotionCodeId }))

    test('the database failed after Stripe made the code: the next run finds the code Stripe holds for that row and keeps its id', async () => {
      const { stripe, kept, deps } = setup(THREE)
      deps.keep.mockRejectedValueOnce(new Error('failed query with params WELCOME10-AAAAAA'))
      expect(await runImport(planImport(THREE, NOW).toMake, deps)).toEqual({ made: 0, kept: 0, takenByOther: 0, notKept: 1, left: 2, stopped: 'The database could not be written.' })
      const second = await runImport(planImport(after(THREE, kept), NOW).toMake, deps)
      expect(second).toEqual({ made: 2, kept: 1, takenByOther: 0, notKept: 0, left: 0, stopped: null })
      expect(kept).toEqual([['sub-1', 'WELCOME10-AAAAAA', 'promo_fake1'], ['sub-2', 'WELCOME10-BBBBBB', 'promo_fake2'], ['sub-3', 'WELCOME10-CCCCCC', 'promo_fake3']])
      // One code of each text at Stripe: nothing was made twice
      expect(stripe.made.map((one) => one.code)).toEqual(['WELCOME10-AAAAAA', 'WELCOME10-BBBBBB', 'WELCOME10-CCCCCC'])
      // And a third run has nothing to do
      expect(planImport(after(THREE, kept), NOW).toMake).toEqual([])
    })

    test('Stripe made the code and its answer was lost (a timeout): the run stops, and the next run keeps the code Stripe holds', async () => {
      const { stripe, kept, deps } = setup(THREE)
      stripe.lost = 1
      const first = await runImport(planImport(THREE, NOW).toMake, deps)
      expect(first).toMatchObject({ made: 0, left: 3 })
      expect(first.stopped).toMatch(/^Stripe failed: /)
      expect(await runImport(planImport(after(THREE, kept), NOW).toMake, deps)).toEqual({ made: 2, kept: 1, takenByOther: 0, notKept: 0, left: 0, stopped: null })
      expect(kept[0]).toEqual(['sub-1', 'WELCOME10-AAAAAA', 'promo_fake1'])
    })

    test('the row had changed when the id was to be written: counted, and the next run reads the row as it then is', async () => {
      const { kept, deps } = setup(THREE)
      deps.keep.mockResolvedValueOnce(false)
      expect(await runImport(planImport(THREE, NOW).toMake, deps)).toEqual({ made: 2, kept: 0, takenByOther: 0, notKept: 1, left: 0, stopped: null })
      // Unchanged after all (the write lost a race): found and kept
      expect(await runImport(planImport(after(THREE, kept), NOW).toMake, deps)).toEqual({ made: 0, kept: 1, takenByOther: 0, notKept: 0, left: 0, stopped: null })
    })
  })

  test('a 400 with no active code of that text behind it was a real refusal: the run stops there with its kind, since the next row would fail the same way', async () => {
    const { stripe, kept, deps, plan } = setup(THREE)
    const why = 'StripeInvalidRequestError (type invalid_request_error, HTTP 400)'
    stripe.next.push({ kind: 'made', id: 'promo_fake1', code: 'WELCOME10-AAAAAA' }, { kind: 'taken', why })
    expect(await runImport(plan.toMake, deps)).toEqual({ made: 1, kept: 0, takenByOther: 0, notKept: 0, left: 2, stopped: `Stripe refused: ${why}` })
    expect(stripe.finds).toEqual(['WELCOME10-BBBBBB'])
    expect(stripe.calls).toHaveLength(2)
    expect(kept).toHaveLength(1)
  })

  test('a code of that text that was switched off does not count: only an active one can be what the 400 was about', async () => {
    const { stripe, deps } = setup([row()])
    stripe.hold('WELCOME10-AAAAAA', 'sub-1')
    await stripe.codes.deactivatePromotionCode('promo_fake1')
    stripe.next.push({ kind: 'taken', why: 'x' })
    expect(await runImport(planImport([row()], NOW).toMake, deps)).toMatchObject({ kept: 0, takenByOther: 0, left: 1, stopped: 'Stripe refused: x' })
  })

  test('the look-up failing stops the run, with no message of Stripe\'s', async () => {
    const { stripe, deps, plan } = setup(THREE)
    stripe.hold('WELCOME10-AAAAAA', 'sub-1')
    stripe.findNext.push(Object.assign(new Error('No such thing: WELCOME10-AAAAAA for someone@example.com'), { name: 'StripeAPIError', type: 'StripeAPIError', rawType: 'api_error', statusCode: 500 }))
    expect(await runImport(plan.toMake, deps)).toEqual({ made: 0, kept: 0, takenByOther: 0, notKept: 0, left: 3, stopped: 'Stripe failed: StripeAPIError (type api_error, HTTP 500)' })
  })

  test('a found code is kept by the same guarded write: a row that changed is not written over, and a failing write stops the run', async () => {
    const one = setup([row()])
    one.stripe.hold('WELCOME10-AAAAAA', 'sub-1')
    one.deps.keep.mockResolvedValueOnce(false)
    expect(await runImport(one.plan.toMake, one.deps)).toEqual({ made: 0, kept: 0, takenByOther: 0, notKept: 1, left: 0, stopped: null })
    const two = setup(THREE)
    two.stripe.hold('WELCOME10-AAAAAA', 'sub-1')
    two.deps.keep.mockRejectedValueOnce(new Error('failed query'))
    expect(await runImport(two.plan.toMake, two.deps)).toEqual({ made: 0, kept: 0, takenByOther: 0, notKept: 1, left: 2, stopped: 'The database could not be written.' })
  })

  test('a refusal stops the run there (the coupon, the key\'s permissions: the next would be refused too), and says how many are left', async () => {
    const { stripe, kept, deps, plan } = setup(THREE)
    stripe.next.push({ kind: 'made', id: 'promo_fake1', code: 'WELCOME10-AAAAAA' }, { kind: 'refused', why: 'StripeInvalidRequestError (type invalid_request_error, code resource_missing, HTTP 400)' })
    expect(await runImport(plan.toMake, deps)).toEqual({ made: 1, kept: 0, takenByOther: 0, notKept: 0, left: 2, stopped: 'Stripe refused: StripeInvalidRequestError (type invalid_request_error, code resource_missing, HTTP 400)' })
    expect(stripe.calls).toHaveLength(2)
    expect(kept).toHaveLength(1)
  })

  test('Stripe failing stops the run too, with no message of Stripe\'s (it can quote the code)', async () => {
    const { stripe, deps, plan } = setup(THREE)
    stripe.next.push(Object.assign(new Error('No such thing: WELCOME10-AAAAAA for someone@example.com'), { name: 'StripeAPIError', type: 'StripeAPIError', rawType: 'api_error', statusCode: 500 }))
    const counts = await runImport(plan.toMake, deps)
    expect(counts).toMatchObject({ made: 0, left: 3 })
    expect(counts.stopped).toBe('Stripe failed: StripeAPIError (type api_error, HTTP 500)')
    expect(stripe.calls).toHaveLength(1)
  })

  test('a row that changed while its code was made (another code now, or a Stripe code already) is not written over: counted', async () => {
    const { deps, plan } = setup(THREE)
    deps.keep.mockResolvedValueOnce(false)
    expect(await runImport(plan.toMake, deps)).toEqual({ made: 2, kept: 0, takenByOther: 0, notKept: 1, left: 0, stopped: null })
  })

  test('the database failing on a write stops the run: the code made is counted as not kept, and nothing of the error is said', async () => {
    const { deps, plan } = setup(THREE)
    deps.keep.mockRejectedValueOnce(new Error('failed query with params WELCOME10-AAAAAA'))
    const counts = await runImport(plan.toMake, deps)
    expect(counts).toEqual({ made: 0, kept: 0, takenByOther: 0, notKept: 1, left: 2, stopped: 'The database could not be written.' })
  })

  test('an answer that is another code than the one asked for is never kept', async () => {
    const { stripe, kept, deps, plan } = setup([row()])
    stripe.next.push({ kind: 'made', id: 'promo_fake9', code: 'WELCOME10-ZZZZZZ' })
    expect(await runImport(plan.toMake, deps)).toMatchObject({ made: 0, notKept: 1, stopped: null })
    expect(kept).toEqual([])
  })

  test('what a run says: counts only', async () => {
    const { stripe, deps, plan } = setup(THREE)
    stripe.hold('WELCOME10-BBBBBB')
    stripe.hold('WELCOME10-CCCCCC', 'sub-3')
    const said = importSummary(await runImport(plan.toMake, deps))
    expect(said).toEqual([
      'Made in Stripe and kept: 1.',
      'Found in Stripe, made for the same subscriber by an earlier run, and kept: 1.',
      'Active in Stripe for another subscriber or for none, and left: 1 (an order paid with one records Stripe\'s id, and the code is not switched off).',
    ])
    expect(importSummary({ made: 1, kept: 0, takenByOther: 0, notKept: 1, left: 4, stopped: 'Stripe refused: x' })).toEqual([
      'Made in Stripe and kept: 1.',
      'In Stripe and NOT kept: 1 (the row changed or the write failed). Run again: a code Stripe holds for a row is found and kept.',
      'Stopped. Stripe refused: x',
      'Not tried: 4. Run again once that is put right: a row that holds a Stripe code is left alone, and a code made but not kept is found and kept.',
    ])
    for (const line of said) for (const secret of ['sub-', 'WELCOME10', 'promo_']) expect(line).not.toContain(secret)
  })
})

describe('the key guard: a key is used only for the database of its own kind', () => {
  const facts = (over: Partial<KeyFacts> = {}): KeyFacts => ({ mode: 'test', keySource: '.env.local', coupon: 'invented-coupon', couponSource: '.env.local', ...over })
  const refused = (args: string[], over: Partial<KeyFacts>) => {
    try {
      keyRule(args, facts(over))
    } catch (error) {
      expect(error).toBeInstanceOf(RunnerError)
      return (error as Error).message
    }
    return null
  }

  test('the copy with a test key: a dry run and an apply both pass, and say the key\'s kind and nothing of it', () => {
    expect(keyRule([], facts())).toBe('Stripe: a test key, and a coupon is set.')
    expect(keyRule(['--apply', '--host', 'x'], facts())).toBe('Stripe: a test key, and a coupon is set.')
  })

  test('a live key without --production is refused before anything is read, in a dry run too', () => {
    for (const args of [[], ['--apply', '--host', 'x']]) {
      expect(refused(args, { mode: 'live' })).toBe('A live Stripe key, but this run is not production\'s (no --production). Nothing read.')
      expect(refused(args, { mode: 'live', keySource: 'environment' })).toBe('A live Stripe key, but this run is not production\'s (no --production). Nothing read.')
    }
  })

  test('--production takes only a live key, given in the command\'s own environment, and a coupon given there too', () => {
    const production = ['--production', '--apply', '--host', 'x']
    expect(keyRule(production, facts({ mode: 'live', keySource: 'environment', couponSource: 'environment' }))).toBe('Stripe: a live key, and a coupon is set.')
    expect(refused(production, { mode: 'test', keySource: 'environment', couponSource: 'environment' })).toBe('--production, but the Stripe key is a test key: its codes would not work for production\'s customers. Nothing read.')
    expect(refused(production, { mode: 'live', keySource: '.env.local', couponSource: 'environment' })).toBe("--production, but STRIPE_SECRET_KEY came from .env.local. Nothing read. Give production's key in this command's environment.")
    expect(refused(production, { mode: 'live', keySource: 'environment', couponSource: '.env.local' })).toBe("--production, but STRIPE_WELCOME_COUPON came from .env.local. Nothing read. Give the live coupon's id in this command's environment.")
  })

  test('something set that is not a secret key is refused', () => {
    expect(refused([], { mode: 'invalid' })).toBe('STRIPE_SECRET_KEY is set and is not a Stripe secret key. Nothing read.')
  })

  test('a dry run needs no key and no coupon; an apply needs both', () => {
    expect(keyRule([], facts({ mode: 'off', keySource: 'none', coupon: null, couponSource: 'none' }))).toBe('Stripe: no key and no coupon are set. A dry run needs neither.')
    expect(keyRule(['--production'], facts({ mode: 'off', keySource: 'none', coupon: null, couponSource: 'none' }))).toBe('Stripe: no key and no coupon are set. A dry run needs neither.')
    expect(refused(['--apply', '--host', 'x'], { mode: 'off', keySource: 'none' })).toBe('--apply needs STRIPE_SECRET_KEY. Nothing read.')
    expect(refused(['--apply', '--host', 'x'], { coupon: null, couponSource: 'none' })).toBe('--apply needs STRIPE_WELCOME_COUPON, the coupon the codes are made under. Nothing read.')
  })

  test('what the Stripe client is given: production\'s live key is used as production; anything else can only ever use a test key, and only it may be pointed at the fake', () => {
    const env = { STRIPE_SECRET_KEY: 'sk_live_invented', STRIPE_API_BASE: 'http://127.0.0.1:3104', VERCEL_ENV: 'preview', DATABASE_URL: 'never-passed-on' }
    // Both names, set by the flag itself: the command on the day names neither, and stripe.ts takes a live key only where both say production
    expect(stripeEnvFor(['--production'], env)).toEqual({ STRIPE_SECRET_KEY: 'sk_live_invented', VERCEL_ENV: 'production', NODE_ENV: 'production' })
    expect(clientOptions(stripeEnvFor(['--production'], env)).key).toBe('sk_live_invented')
    expect(clientOptions(stripeEnvFor(['--production'], { ...env, NODE_ENV: 'development', VERCEL_ENV: undefined })).key).toBe('sk_live_invented')
    expect(stripeEnvFor([], { ...env, STRIPE_SECRET_KEY: 'sk_test_invented' })).toEqual({ STRIPE_SECRET_KEY: 'sk_test_invented', STRIPE_API_BASE: 'http://127.0.0.1:3104' })
    // Not production: VERCEL_ENV is never passed, so stripe.ts refuses a live key by its own rule as well
    expect(stripeEnvFor([], env)).not.toHaveProperty('VERCEL_ENV')
    expect(stripeEnvFor([], { ...env, NODE_ENV: 'production', VERCEL_ENV: 'production' })).not.toHaveProperty('NODE_ENV')
    expect(() => clientOptions(stripeEnvFor([], { ...env, NODE_ENV: 'production', VERCEL_ENV: 'production' }))).toThrow('Only a Stripe test key is used outside production.')
  })
})
