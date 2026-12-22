// What npm run e2e's server is told about the photo store, over whatever .env.local holds. Tests never reach the
// store, so the run has none: no token (the Photos card says it is not connected, the token route answers 503),
// whether or not this machine's .env.local has one. And an invented host for the image optimizer's rule, so the
// browser spec can see a store photo asked of the optimizer: `.invalid` never resolves (RFC 6761), and the spec
// answers the optimizer's address itself, so nothing is fetched from it.
export const E2E_PHOTO_HOST = 'photos.e2e.invalid'
// The repo backup stays OFF for the main server (PHOTO_BACKUP, photoDisplay.ts), so the specs see the stored addresses
// they put in and the Photos card says the store is not connected. The website's feed and photo route are checked
// (tests/e2e/store.spec.ts) on the second server (E2E_NO_PUBLISHABLE_PORT), which has the backup ON and an invented
// photo origin of its own (E2E_BACKUP_ENV). The feed's secret is invented too, so the run never takes the studio's.
export const E2E_STORE_API_SECRET = 'e2e-store-feed-not-a-real-secret'
// The website checkout (tests/e2e/checkout.spec.ts): the site a paid customer comes back to is invented (never the
// studio's, and `.invalid` never resolves), and the main server has the flat test rate as its one rate source.
// The second server has none (E2E_BACKUP_ENV), so the spec sees an address that cannot be priced on the same rows.
export const E2E_STORE_SITE_URL = 'https://site.e2e.invalid'
export const E2E_TEST_FLAT_RATE_CENTS = 1500
export const E2E_TEXT_NUMBER = '3105550100'
export const E2E_STORE_ENV = {
  BLOB_READ_WRITE_TOKEN: '',
  NEXT_PUBLIC_PHOTO_HOST: E2E_PHOTO_HOST,
  PHOTO_BACKUP: '',
  STORE_API_SECRET: E2E_STORE_API_SECRET,
  STORE_PHOTO_ORIGIN: '',
  STORE_SITE_URL: E2E_STORE_SITE_URL,
  STORE_TEST_FLAT_RATE_CENTS: String(E2E_TEST_FLAT_RATE_CENTS),
  // Mail: the run has no key and no allowed address, whatever .env.local holds, so nothing can leave it (Emails tab: "Email is not set up yet.")
  RESEND_API_KEY: '',
  MAIL_ALLOWED_TO: '',
  // The studio's number for texts is invented too (a 555-01xx number is never a real one), so the run never shows the machine's own
  STUDIO_TEXT_NUMBER: E2E_TEXT_NUMBER,
}
// And Stripe stood in: the run's server never takes a key, a signing secret or an address from .env.local. It has
// an invented test key (it looks like one, so payments are on in test mode, but Stripe would refuse it) and is
// pointed at the fake Stripe scripts/e2e-server.ts starts on E2E_FAKE_STRIPE_PORT (scripts/fakeStripe.ts).
// stripe.ts honours STRIPE_API_BASE only with a test key and outside production, so nothing here can reach Stripe.
export const E2E_FAKE_STRIPE_PORT = 3102
export const E2E_FAKE_STRIPE = `http://127.0.0.1:${E2E_FAKE_STRIPE_PORT}`
// The webhook's signing secret is invented too: tests/e2e/webhook.spec.ts signs its own events with it, by Stripe's
// documented scheme, and the run's server verifies them with the SDK. No event from Stripe could carry it.
// Each invented value is built from Stripe's prefix and the rest, here and nowhere else (the others import them),
// so no tracked file holds a string a secret scanner takes for a real one (scripts/secretScan.ts, in npm run check).
export const E2E_WEBHOOK_SECRET = 'whsec_' + 'e2eInventedNotARealSigningSecret'
export const E2E_STRIPE_KEY = 'sk_test_' + 'e2eInventedNotARealKey'
// The studio's pickup tax location is invented too (not a secret, but the run must never take the sandbox's).
export const E2E_TAX_PICKUP_LOCATION = 'taxloc_' + 'e2eInventedPickupPlace'
// The publishable key is invented too (public by design, so not a secret, but the run must never take the
// sandbox's). STRIPE_API_BASE pointing at the fake also makes the pay page mount a stand-in in place of Stripe's
// form (embeddedStandIn, stripe.ts), so no page of the run loads Stripe.js.
export const E2E_PUBLISHABLE_KEY = 'pk_test_' + 'e2eInventedPublishableKey'
// A second server on the same build, with the publishable key blank (set, so Next's reading of .env.local keeps
// it blank): the pay page's calm closed state while the key is missing (pay.spec.ts). Started by e2e-server.ts.
export const E2E_NO_PUBLISHABLE_PORT = 3103
export const E2E_STRIPE_ENV = {
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: E2E_PUBLISHABLE_KEY,
  // Never the studio's public site: links and Stripe's return come back to the run's own server
  PAY_LINK_BASE: '',
  STRIPE_SECRET_KEY: E2E_STRIPE_KEY,
  STRIPE_WEBHOOK_SECRET: E2E_WEBHOOK_SECRET,
  STRIPE_API_BASE: E2E_FAKE_STRIPE,
  STRIPE_TAX_PICKUP_LOCATION: E2E_TAX_PICKUP_LOCATION,
}

// Shippo stood in the same way: an invented test key (shippo.ts takes SHIPPO_API_BASE only with a `shippo_test_` key,
// outside production) and the fake Shippo scripts/e2e-server.ts starts on E2E_FAKE_SHIPPO_PORT (scripts/fakeShippo.ts).
// Both servers get it, so no run takes the studio's key, and nothing in a run can reach Shippo.
export const E2E_FAKE_SHIPPO_PORT = 3104
export const E2E_FAKE_SHIPPO = `http://127.0.0.1:${E2E_FAKE_SHIPPO_PORT}`
export const E2E_SHIPPO_KEY = 'shippo_test_' + 'e2eInventedNotARealKey'
export const E2E_SHIPPO_ENV = { SHIPPO_API_KEY: E2E_SHIPPO_KEY, SHIPPO_API_BASE: E2E_FAKE_SHIPPO }

// The email capture (the website's popup: src/email-capture) pinned the same way, so a run never depends on this
// machine's .env.local, which may hold DISCOUNT_CODES=stripe, a coupon, a capture key, origins and the shop's names.
// The main server makes Shopify codes (DISCOUNT_CODES blank) with no shop to ask, so a code is never made and no
// shop is ever reached; its capture key is invented, and so are the origins its CORS answers with (`.invalid`
// never resolves; tests/e2e/email-capture.spec.ts asks with these). Blank is set, not left out: Next's reading of
// .env.local keeps a variable already set.
export const E2E_CAPTURE_KEY = 'e2e-capture-' + 'invented-not-a-real-key'
export const E2E_ALLOWED_ORIGINS = `${E2E_STORE_SITE_URL},https://www.site.e2e.invalid`
export const E2E_CAPTURE_ENV = {
  DISCOUNT_CODES: '',
  STRIPE_WELCOME_COUPON: '',
  EMAIL_CAPTURE_API_KEY: E2E_CAPTURE_KEY,
  ALLOWED_ORIGINS: E2E_ALLOWED_ORIGINS,
  SHOPIFY_SHOP_DOMAIN: '',
  SHOPIFY_ADMIN_ACCESS_TOKEN: '',
}
// Welcome codes made at Stripe (DISCOUNT_CODES=stripe) are checked on the second server alone, over the main
// server's capture settings: `stripe`, and the one coupon the fake Stripe knows (FAKE_COUPON, scripts/fakeStripe.ts;
// e2eEnvJoin.test.ts holds the two equal). Its mail is off like the main server's, so the welcome email of a spec's
// subscriber goes nowhere (tests/e2e/discount.spec.ts).
export const E2E_CODES_ENV = { DISCOUNT_CODES: 'stripe', STRIPE_WELCOME_COUPON: 'fake-welcome-10' }

/** The second server's own: the repo backup on, photo addresses on its own origin (the store spec's), and no rate source (the checkout spec's). */
export const E2E_BACKUP_ENV = { PHOTO_BACKUP: 'on', STORE_PHOTO_ORIGIN: `http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}`, STORE_TEST_FLAT_RATE_CENTS: '' }

/**
 * The environment the run's main server (and its build) is started with: the process's own, then the run's invented
 * store, Stripe, Shippo and email-capture values over it (so no key or switch of the machine's reaches a server), the tests' database, the build folder, the port.
 */
export function mainServerEnv(base: NodeJS.ProcessEnv, databaseUrl: string, distDir: string, port: number): NodeJS.ProcessEnv {
  return { ...base, ...E2E_STORE_ENV, ...E2E_STRIPE_ENV, ...E2E_SHIPPO_ENV, ...E2E_CAPTURE_ENV, DATABASE_URL: databaseUrl, NEXT_DIST_DIR: distDir, NEXTAUTH_URL: `http://127.0.0.1:${port}` }
}

/**
 * The second server's: the main one's, with the repo backup on, no flat rate, no publishable key and welcome codes made at Stripe, at its own port.
 * And the pay link base SET, to the run's invented site (the main server's is blank): on this server a pay link reads
 * the site's address and its own /pay/<token> answers with a redirect there (tests/e2e/pay-on-site.spec.ts).
 */
export function keylessServerEnv(main: NodeJS.ProcessEnv, port: number): NodeJS.ProcessEnv {
  return { ...main, ...E2E_BACKUP_ENV, ...E2E_CODES_ENV, NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: '', PAY_LINK_BASE: E2E_STORE_SITE_URL, NEXTAUTH_URL: `http://127.0.0.1:${port}` }
}
