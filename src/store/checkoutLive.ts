import 'server-only'
import { randomUUID } from 'node:crypto'
import manifest from '@/catalog/photoBackup.json'
import { photoBackupOn } from '@/catalog/photoDisplay'
import { clientIp, readJsonBody } from '@/email-capture/request'
import { db } from '@/db'
import { readPayOrder } from '@/payments/queries'
import { STRIPE_API_VERSION, checkoutPayments, orderPayments, publishableKey, taxPickupLocation } from '@/payments/stripe'
import { getShippingSettings, getStripeSettings } from '@/settings/queries'
import { composedRateSource } from '@/shipping/composedSource'
import { shippingOf } from '@/shipping/queries'
import { quoteShipment } from '@/shipping/shippo'
import { newStatusToken } from './checkout'
import { currentHeld, type Answer, type CheckoutDeps } from './checkoutCore'
import { liveCheckoutRows } from './checkoutRows'
import { liveLinkStore } from './linkRead'
import { officeTask } from './officeTask'
import { createOrderShippingHandler, type PayOrderStore } from './payOrder'
import { storeOrigin } from './origin'
import { readCartRows } from './read'
import { createShippingHandler } from './shipping'
import { createStartHandler } from './start'

// The website checkout's calls as this server runs them: the real database, Stripe, settings and rate
// source behind the handlers of start.ts and shipping.ts. The two routes are thin: they read the request and
// answer with what the handler says.

/** The largest body either call reads: 50 cart lines are about 6 KB. */
const MAX_BODY_BYTES = 32 * 1024

/**
 * One set of limits and turns for both calls, kept on globalThis: under `next dev` each route is its own
 * bundle (and a hot reload makes a new module), and the two calls must still take turns per checkout. ONLY the
 * limits and the turns are kept there (and rebuilt when their shape is not this code's: `currentHeld`): the handlers are built from them by each module, so a hot reload never
 * leaves a running server on handlers of an older shape (one that does not read the body the route now hands on).
 */
const HELD = Symbol.for('squarage.store.checkout.state')
function handlers() {
  const holder = globalThis as { [HELD]?: unknown }
  // A held object of an older shape (a process that predates a limit) is replaced; a current one keeps its counters
  const held = currentHeld(holder[HELD])
  holder[HELD] = held
  const { limits, turns } = held
  return { start: createStartHandler(limits, turns), shipping: createShippingHandler(limits, turns), orderShipping: createOrderShippingHandler(limits, turns) }
}

/** An office order behind its pay token, as this server reads it: the pay page's own read, its own two statements, and the order's Stripe for the website's page. */
function liveOrders(): PayOrderStore {
  return {
    payments: orderPayments(),
    read: readPayOrder,
    store: async (statement) => {
      if (!db) throw new Error('No database: the order cannot be saved.')
      return (await db.execute(statement)).rows
    },
  }
}

/** Read at each request, so a changed variable needs no rebuild. The rate source is the real one (local delivery, carriers, freight) with the dev-only flat test rate behind it for products not set up yet (src/shipping/composedSource.ts). */
export function liveDeps(): CheckoutDeps {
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
    links: liveLinkStore(),
    orders: liveOrders(),
    office: officeTask,
    rates: composedRateSource({ shippingOf, settings: getShippingSettings, quote: quoteShipment, log: (line) => console.error(line) }),
    mint: () => ({ checkoutId: randomUUID(), orderId: randomUUID(), projectId: randomUUID(), statusToken: newStatusToken() }),
    now: () => new Date(),
    log: (line) => console.error(line),
  }
}

/** Never cached, by anything: the answer holds a client secret. */
const respond = (answer: Answer) => Response.json(answer.body, { status: answer.status, headers: { 'Cache-Control': 'no-store', ...answer.headers } })

const partsOf = (request: Request) => ({ authorization: request.headers.get('authorization'), callerIp: clientIp(request.headers), clientIp: request.headers.get('x-store-client-ip') })

export async function startCheckout(request: Request, deps: CheckoutDeps = liveDeps()): Promise<Response> {
  // The body (at most 32 KB) is read by the handler, after it has checked the secret
  return respond(await handlers().start({ ...partsOf(request), readBody: () => readJsonBody(request, MAX_BODY_BYTES) }, deps))
}

/** POST /api/store/checkout/order/shipping: an office order's address, by its pay token in the body (payOrder.ts). */
export async function quoteOrderShipping(request: Request, deps: CheckoutDeps = liveDeps()): Promise<Response> {
  return respond(await handlers().orderShipping({ ...partsOf(request), readBody: () => readJsonBody(request, MAX_BODY_BYTES) }, deps))
}

export async function quoteShipping(request: Request, checkoutId: string, deps: CheckoutDeps = liveDeps()): Promise<Response> {
  return respond(await handlers().shipping({ ...partsOf(request), checkoutId, readBody: () => readJsonBody(request, MAX_BODY_BYTES) }, deps))
}
