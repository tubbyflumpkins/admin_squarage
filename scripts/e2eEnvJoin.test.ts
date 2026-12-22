// @vitest-environment node
import { E2E_ALLOWED_ORIGINS, E2E_CAPTURE_KEY, E2E_FAKE_SHIPPO, E2E_NO_PUBLISHABLE_PORT, keylessServerEnv, mainServerEnv } from './e2eEnv'
import { FAKE_COUPON } from './fakeStripe'

// The environments the run's servers are started with (scripts/e2e-server.ts builds them with these two functions):
// none holds a mail key or an allowed address, every one reaches the fake Shippo, whatever the machine's own settings hold.

const machine = { RESEND_API_KEY: 're_machine_key', MAIL_ALLOWED_TO: 'someone@example.test', STUDIO_TEXT_NUMBER: '2125550199', SHIPPO_API_KEY: 'shippo_live_machine', SHIPPO_API_BASE: 'https://api.shippo.example', PATH: '/bin', NODE_ENV: 'test' } as NodeJS.ProcessEnv
const main = mainServerEnv(machine, 'postgres://tests.invalid/db', '.next-e2e', 3101)
const keyless = keylessServerEnv(main, E2E_NO_PUBLISHABLE_PORT)

test.each([['the main server', main], ['the second server', keyless]])('%s: no mail key, no allowed address, the fake Shippo, whatever the machine holds', (_, env) => {
  expect(env.RESEND_API_KEY).toBe('')
  expect(env.MAIL_ALLOWED_TO).toBe('')
  expect(env.STUDIO_TEXT_NUMBER).toBe('3105550100')
  expect(env.SHIPPO_API_BASE).toBe(E2E_FAKE_SHIPPO)
  expect(env.SHIPPO_API_KEY).toMatch(/^shippo_test_/)
  expect(env.PATH).toBe('/bin')
})

test('each is at its own port and the tests\' database', () => {
  expect(main.NEXTAUTH_URL).toBe('http://127.0.0.1:3101')
  expect(keyless.NEXTAUTH_URL).toBe(`http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}`)
  expect(keyless.DATABASE_URL).toBe('postgres://tests.invalid/db')
  expect(keyless.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY).toBe('')
  // The pay link base: blank on the main server (links are its own), the invented site on the second (links are the site's)
  expect(main.PAY_LINK_BASE).toBe('')
  expect(keyless.PAY_LINK_BASE).toBe('https://site.e2e.invalid')
})

// The email capture's settings never come from the machine (its .env.local may hold DISCOUNT_CODES=stripe, a coupon,
// a capture key, origins and the shop's own names): the main server makes no Stripe code and reaches no shop, and
// welcome codes made at Stripe are checked on the second server alone (tests/e2e/discount.spec.ts).
const held = {
  ...machine,
  DISCOUNT_CODES: 'stripe',
  STRIPE_WELCOME_COUPON: 'machine-coupon',
  EMAIL_CAPTURE_API_KEY: 'machine-capture-key',
  ALLOWED_ORIGINS: 'http://127.0.0.1:3000,https://machine.example',
  SHOPIFY_SHOP_DOMAIN: 'machine-shop.example',
  SHOPIFY_ADMIN_ACCESS_TOKEN: 'machine-shop-token',
}

test('the main server, whatever the machine holds: Shopify codes (DISCOUNT_CODES blank) with no shop to ask, no coupon, an invented capture key and invented origins', () => {
  for (const base of [machine, held]) {
    const env = mainServerEnv(base, 'postgres://tests.invalid/db', '.next-e2e', 3101)
    expect(env.DISCOUNT_CODES).toBe('')
    expect(env.STRIPE_WELCOME_COUPON).toBe('')
    expect(env.SHOPIFY_SHOP_DOMAIN).toBe('')
    expect(env.SHOPIFY_ADMIN_ACCESS_TOKEN).toBe('')
    expect(env.EMAIL_CAPTURE_API_KEY).toBe(E2E_CAPTURE_KEY)
    expect(env.ALLOWED_ORIGINS).toBe(E2E_ALLOWED_ORIGINS)
    expect(JSON.stringify(env)).not.toMatch(/machine-coupon|machine-capture-key|machine\.example|machine-shop/)
  }
  expect(E2E_CAPTURE_KEY).toMatch(/^e2e-/)
  // The origins a spec can ask with: plain web origins that resolve nowhere, the first of them the one echoed to a stranger
  expect(E2E_ALLOWED_ORIGINS.split(',')).toEqual(['https://site.e2e.invalid', 'https://www.site.e2e.invalid'])
})

test('the second server makes welcome codes at the fake Stripe, under the fake\'s coupon; everything else of the capture is the main server\'s, and none of it the machine\'s', () => {
  for (const base of [machine, held]) {
    const second = keylessServerEnv(mainServerEnv(base, 'postgres://tests.invalid/db', '.next-e2e', 3101), E2E_NO_PUBLISHABLE_PORT)
    expect([second.DISCOUNT_CODES, second.STRIPE_WELCOME_COUPON, second.EMAIL_CAPTURE_API_KEY]).toEqual(['stripe', FAKE_COUPON, E2E_CAPTURE_KEY])
    expect([second.ALLOWED_ORIGINS, second.SHOPIFY_SHOP_DOMAIN, second.SHOPIFY_ADMIN_ACCESS_TOKEN]).toEqual([E2E_ALLOWED_ORIGINS, '', ''])
    // Its mail stays off, so the welcome email of a spec's subscriber goes nowhere
    expect(second.RESEND_API_KEY).toBe('')
    expect(JSON.stringify(second)).not.toMatch(/machine-coupon|machine-capture-key|machine\.example|machine-shop/)
  }
})
