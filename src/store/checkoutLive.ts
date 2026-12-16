import 'server-only'
import { randomUUID } from 'node:crypto'
import manifest from '@/catalog/photoBackup.json'
import { photoBackupOn } from '@/catalog/photoDisplay'
import { clientIp, readJsonBody } from '@/email-capture/request'
import { STRIPE_API_VERSION, checkoutPayments, publishableKey, taxPickupLocation } from '@/payments/stripe'
import { getStripeSettings } from '@/settings/queries'
import { testFlatRateSource } from '@/shipping/testFlatRate'
import { newStatusToken } from './checkout'
import { createTurns, storeLimits, type Answer, type CheckoutDeps } from './checkoutCore'
import { liveCheckoutRows } from './checkoutRows'
import { storeOrigin } from './origin'
import { readCartRows } from './read'
import { createShippingHandler } from './shipping'
import { createStartHandler } from './start'

// The website checkout's two calls as this server runs them: the real database, Stripe, settings and rate
// source behind the handlers of start.ts and shipping.ts. The two routes are thin: they read the request and
// answer with what the handler says.

/** The largest body either call reads: 50 cart lines are about 6 KB. */
const MAX_BODY_BYTES = 32 * 1024

/**
 * One set of limits and turns for both calls, kept on globalThis: under `next dev` each route is its own
 * bundle (and a hot reload makes a new module), and the two calls must still take turns per checkout.
 */
const HELD = Symbol.for('squarage.store.checkout')
type Held = { start: ReturnType<typeof createStartHandler>; shipping: ReturnType<typeof createShippingHandler> }
function handlers(): Held {
  const holder = globalThis as { [HELD]?: Held }
  if (!holder[HELD]) {
    const limits = storeLimits()
    const turns = createTurns()
    holder[HELD] = { start: createStartHandler(limits, turns), shipping: createShippingHandler(limits, turns) }
  }
  return holder[HELD]
}

/** Read at each request, so a changed variable needs no rebuild. The rate source is the seam: the carriers come in beside the test flat rate (src/shipping). */
function liveDeps(): CheckoutDeps {
  return {
    secret: process.env.STORE_API_SECRET,
    siteUrl: storeOrigin(process.env.STORE_SITE_URL),
    payments: checkoutPayments(),
    publishableKey: publishableKey(),
    apiVersion: STRIPE_API_VERSION,
    settings: async () => ({ tax: (await getStripeSettings()).tax, pickupLocation: taxPickupLocation() }),
    catalog: readCartRows,
    photos: { origin: storeOrigin(process.env.STORE_PHOTO_ORIGIN), backup: photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP }), manifest },
    rows: liveCheckoutRows(),
    rates: testFlatRateSource(),
    mint: () => ({ checkoutId: randomUUID(), orderId: randomUUID(), projectId: randomUUID(), statusToken: newStatusToken() }),
    now: () => new Date(),
    log: (line) => console.error(line),
  }
}

/** Never cached, by anything: the answer holds a client secret. */
const respond = (answer: Answer) => Response.json(answer.body, { status: answer.status, headers: { 'Cache-Control': 'no-store', ...answer.headers } })

const partsOf = (request: Request) => ({ authorization: request.headers.get('authorization'), callerIp: clientIp(request.headers), clientIp: request.headers.get('x-store-client-ip') })

export async function startCheckout(request: Request): Promise<Response> {
  // The body is read whoever asks (at most 32 KB); the handler checks the secret before it looks at it
  const body = await readJsonBody(request, MAX_BODY_BYTES)
  return respond(await handlers().start({ ...partsOf(request), body }, liveDeps()))
}

export async function quoteShipping(request: Request, checkoutId: string): Promise<Response> {
  const body = await readJsonBody(request, MAX_BODY_BYTES)
  return respond(await handlers().shipping({ ...partsOf(request), checkoutId, body }, liveDeps()))
}
