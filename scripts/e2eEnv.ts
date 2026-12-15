// What npm run e2e's server is told about the photo store, over whatever .env.local holds. Tests never reach the
// store, so the run has none: no token (the Photos card says it is not connected, the token route answers 503),
// whether or not this machine's .env.local has one. And an invented host for the image optimizer's rule, so the
// browser spec can see a store photo asked of the optimizer: `.invalid` never resolves (RFC 6761), and the spec
// answers the optimizer's address itself, so nothing is fetched from it.
export const E2E_PHOTO_HOST = 'photos.e2e.invalid'
// And the repo backup off (PHOTO_BACKUP, photoDisplay.ts), so the specs see the stored addresses they put in.
export const E2E_STORE_ENV = { BLOB_READ_WRITE_TOKEN: '', NEXT_PUBLIC_PHOTO_HOST: E2E_PHOTO_HOST, PHOTO_BACKUP: '' }
// And no Stripe: the run's server never takes a key, a signing secret or the fake's address from .env.local. Set
// empty here, so payments() is null ("not connected"). Whatever starts a fake Stripe for the run sets them itself.
export const E2E_STRIPE_ENV = { STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRET: '', STRIPE_API_BASE: '' }
