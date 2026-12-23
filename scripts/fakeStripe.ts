/**
 * The browser tests' stand-in for Stripe (npm run e2e; never under src/, never in production). scripts/e2e-server.ts
 * starts it on 127.0.0.1, and the run's server is pointed at it by STRIPE_API_BASE with an invented test key
 * (scripts/e2eEnv.ts; src/payments/stripe.ts honours that only with a test key and outside production).
 *
 * It answers the calls admin makes, as docs.stripe.com documents them:
 * - POST /v1/checkout/sessions: a new open session, id `cs_test_fake…`, as an embedded one answers (the ui_mode
 *   sent, `embedded_page` with none; no url, a client secret `<id>_secret_fake…`, the return_url, automatic_tax,
 *   expires_at and metadata sent), with its lines' amounts, any shipping options sent (each given a rate id
 *   `shr_fake…`, the first selected) and its totals. `permissions[update_shipping_details]=server_only` without
 *   `shipping_address_collection` is refused (400), as Stripe refuses it
 * - POST /v1/checkout/sessions/:id: an update of an open session (the website checkout's): `line_items` replace
 *   the lines; `collected_information[shipping_details]` sets the address (refused, 400, on a session not made
 *   `server_only`, as Stripe refuses it); `shipping_options[n]` replace the options with new rate ids, the first
 *   selected; `shipping_options=` (empty) clears them; `metadata[key]` pairs are merged into the session's (a key
 *   posted empty is unset), as Stripe merges them. An address with NO options is accepted, as real Stripe
 *   accepts it (and such a session can be paid with no shipping charged): the app is what must never send one.
 *   Any session not open is refused (400); one it never made is 404. It answers the session with its totals: tax
 *   is 10.25% of goods and shipping for a California address on a session with automatic tax, else 0
 * - POST /v1/checkout/sessions/:id/expire: an open one is expired; any other is refused (400); one it never
 *   made is 404 resource_missing
 * - GET /v1/checkout/sessions/:id: the session as it is (its client secret too), or 404
 * - GET /v1/tax/settings: Stripe Tax's settings, `active` by default (`pending`, with `head_office` missing, when told)
 * - GET /v1/tax/registrations: the active registrations, one California one by default (none when told)
 * - POST /v1/promotion_codes: a promotion code under the one coupon the fake knows (FAKE_COUPON), id `promo_fake<n>`,
 *   with the text, expiry, uses and metadata sent. A coupon it does not know is refused as a missing one (400,
 *   `resource_missing`); a text it already holds ACTIVE, in any case, is refused as Stripe was seen to refuse one: a
 *   400 with `code: null`, `param: null` and only words
 * - GET /v1/promotion_codes?code=…: the codes it holds of that text, in any case, active or not (the import's look-up)
 * - POST /v1/promotion_codes/:id `active=false`: the code is switched off (it stays held; its text can then be made
 *   anew); one it does not hold is 404 `resource_missing`; `active=true` on a code switched off is refused (400)
 * - POST /v1/refunds `payment_intent`, `amount`, `metadata[order_id]`, header `Idempotency-Key`: a refund of a payment
 *   the fake holds (one paid through /__fake/complete, or held by /__fake/payment), id `re_fake…`, `succeeded`. As
 *   Stripe: the first answer given a key is kept and a second call with that key is answered with it, marked
 *   `Idempotent-Replayed: true`, a refusal or a 500 too (docs.stripe.com/api/idempotent_requests); the key with another
 *   form is an idempotency error (400). Refunded in full already: 400 `charge_already_refunded`; more than is left: 400 on
 *   the `amount`; a payment it does not hold: 404 `resource_missing`, not kept for the key (nothing ran). With events
 *   set (/__fake/events) each refund made queues a `charge.refunded` for the payment, as Stripe sends one: the
 *   charge's total refunded so far and `metadata.order_id` (held until /__fake/deliver)
 * A session made with `allow_promotion_codes=true` says so, and only such a session takes a code (/__fake/apply below).
 * A session a code was applied to is discounted as Stripe discounts one: a percentage off the lines, nothing off the
 * shipping, the tax worked out on what is left, `total_details.amount_discount` and `discounts` saying so.
 *
 * A spec reads and steers it under /__fake/ (fakeStripe in tests/e2e/pay.ts):
 * - GET /__fake/requests: every Stripe call so far, `{ method, path, form }` (the form-encoded body as pairs)
 * - POST /__fake/reset: no calls, no sessions, every answer back to normal
 * - POST /__fake/apply `{ id, promotion?, percentOff?, force? }`: the customer applies a discount code to the open session
 *   `id` on the page (Stripe.js's applyPromotionCode; no call of the app carries it): `percentOff` (10 with none) off its
 *   lines, by the promotion code `promotion` (`promo_fakeApplied` with none). Refused (400) on a session not made with
 *   `allow_promotion_codes`, as Stripe refuses it, unless `force` (a session changed outside the app: what the paid
 *   webhook's check is for); 404 for a session it does not hold. A promotion code the fake holds that was switched
 *   off is refused too (400), as Stripe refuses it; an id it does not hold is taken as given (a Dashboard code)
 * - POST /__fake/hold `{ id, code }`: a promotion code that exists already, active, with the id given (a code admin
 *   made earlier, whose id a spec stored beside a subscriber)
 * - GET /__fake/promotions: every promotion code held, `{ id, code, coupon, expiresAt, maxRedemptions, active, metadata }`
 * - POST /__fake/answer `{ promotion?: 'ok' | 'error' }` too: `error` makes the next promotion code calls answer 500
 * - POST /__fake/answer `{ create?: 'ok' | 'error' | 'nosecret' | 'unselected', expire?: 'ok' | 'error', update?: 'ok' | 'error' | 'after', address?: 'ok' | 'refuse',
 *   tax?: 'active' | 'pending' | 'error', registration?: boolean }`: what comes next, until reset (`nosecret`: a session with no client secret; `unselected`: a session whose shipping option, sent with it, is not selected, so it is not on the total (a Stripe that does not do what the app counts on);
 *   `error`: a 500 Stripe says not to retry; `tax`: the tax settings' status, or both tax reads failing;
 *   `registration` false: no active tax registration; `read` `error`: a session GET answers 500; `update` `after`: Stripe applies the update and then answers 500, as a lost answer;
 *   `address` `refuse`: an update that sets an address is refused as an address Stripe cannot tax)
 * - POST /__fake/answer `{ refund?: 'ok' | 'disputed' | 'balance' | 'permission' | 'approval' | 'error' | 'pending' }` too: what a refund call
 *   answers next: 400 `charge_disputed`, 400 `balance_insufficient`, 403 (a key without the permission: refused before
 *   anything runs, so not kept for the key), a 500 (kept for the key), or a refund made `pending`. `approval`: the key
 *   is agent-tagged and Stripe's rule for "Refund is created" is on (docs.stripe.com/account/approvals): the ask is
 *   answered 403 `approval_required` and waits as an approval request, no refund made; the same ask again (the same
 *   payment and amount, whatever the key) while it waits is answered 400 with no code and Stripe's words, "There is
 *   already an approval request waiting to be reviewed by an administrator for this action." (as seen on the live
 *   account). Neither is kept for the key: whether Stripe keeps them is not known, and the app reads both alike. The
 *   403 is a guess from how the live answer was read (as a missing permission)
 * - GET /__fake/approvals: the requests waiting, `{ intent, amount }`. POST /__fake/approve `{ deny? }`: a reviewer
 *   approves them all, and each action completes by itself (the refund is made, with its `charge.refunded`), or with
 *   `deny` true they are dropped with nothing made
 * - POST /__fake/payment `{ intent, amount, refunded?, orderId?, method? }` (`method`: `card` with none, `link` or `us_bank_account`:
 *   a refund of a card's or of Link's is answered `succeeded`, a bank debit's `pending`; each sends its `charge.refunded` all the same,
 *   which for a bank debit is an assumption, not seen from Stripe): a payment that exists already at Stripe (an order a spec
 *   wrote as paid), so it can be refunded
 * - GET /__fake/refunds: every refund made, `{ id, intent, amount, key, orderId }`
 * - POST /__fake/sessions `{ id, status }`: a session it holds, made or invented (`open`, `complete`, `expired`); an
 *   invented one is embedded with a client secret, no return address, no tax and no metadata, expiring in a day
 * - GET /__fake/sessions: every session it holds, `{ id, status }`
 *
 * Its own events. Real Stripe sends `checkout.session.expired` for a session the app expires, within about half a
 * second: seen landing on the webhook before the checkout that expired it had kept its replacement (2026-12-15).
 * So the fake can send that event too, signed by Stripe's documented scheme, when a spec asks:
 * - POST /__fake/events `{ to, secret, prefix, when }`: from now until reset, every session expired through the
 *   API makes one `checkout.session.expired` event (id `<prefix>…`), posted to `to` (an address on 127.0.0.1 only)
 *   and signed with `secret`. `when` `at_create`: it is delivered, and its answer waited for, before the next
 *   session is made (so between the app's expire call and its keeping the new session); `held`: only when told
 * - POST /__fake/deliver: delivers the events waiting, now; answers `{ sent }`, each `{ id, type, session, status }`
 * - GET /__fake/events: every event delivered so far, the same shape (`status`: what the endpoint answered; 0: nothing)
 * Events the website checkout's webhook needs (src/store/paidCheckout.ts), made on request, delivered by /__fake/deliver
 * to the same endpoint and signed the same way (so /__fake/events must have been set first):
 * - POST /__fake/complete `{ id, type?, rate?, taxCents?, email?, name?, intent?, subtotalCents?, shippingCents?, currency?, paymentStatus?, broken? }`: the open
 *   session `id` is paid. It becomes `complete` and a `checkout.session.completed` (or `type`: `checkout.session.async_payment_succeeded`)
 *   event is made for it, as a completed elements session carries it: `payment_status` `paid`, a payment intent (`intent`, else a new
 *   one), `amount_total`, `amount_subtotal`, `total_details`, `shipping_cost` (the selected rate: `rate` `second` picks the second
 *   option, `none` takes the shipping off the session, as a customer who confirmed with none would), `customer_details` (`email`, `name`)
 *   and `collected_information`. `taxCents` replaces the tax the fake works out; `subtotalCents`, `shippingCents`, `currency` replace
 *   what the session holds (a wrong amount, for the checks); `broken` is a list of keys of the session (`total_details`, `shipping_cost`,
 *   `collected_information`, `customer_details`, `amount_subtotal`, `amount_total`, `payment_intent`) made unreadable; `email: null`
 *   leaves the customer with none. By default the session is as Stripe's real one (the spike's): the customer's name null and an address of
 *   country and ZIP only, the shipping address with a null line 2, the shipping taxed (`shipping_cost.amount_tax` and `amount_total`),
 *   `automatic_tax.status` `complete`, and the events at the API version the app's calls came at. Answers `{ event, intent }`
 * - POST /__fake/charge `{ type: 'refund' | 'dispute', intent, orderId?, amount?, refunded? }`: a `charge.refunded` or
 *   `charge.dispute.created` event for a payment intent, its charge carrying `metadata.order_id` when `orderId` is given
 * Nothing it holds is real: no key reaches it but the invented one.
 */
import { createHmac } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

type Status = 'open' | 'complete' | 'expired'
/** How a payment the fake holds was paid: what a refund of it goes back to. */
export const PAID_WITH = ['card', 'link', 'us_bank_account'] as const
export type PaidWith = (typeof PAID_WITH)[number]
export type FakeCall = { method: string; path: string; form: [string, string][] }
/** A session the fake holds: what retrieve answers. */
type Held = {
  status: Status; clientSecret: string | null; returnUrl: string | null; automaticTax: boolean; expiresAt: number; metadata: Record<string, string>; reference: string | null
  /** As sent at creation (`embedded_page` with none sent, as this fake always answered). */
  uiMode: string
  /** Made with permissions[update_shipping_details]=server_only: only then may an update set the address. */
  serverOnly: boolean
  /** `placed`: the line names a tax location (`tax_details[performance_location]`), so it is taxed there whatever the address. */
  lines: { amount: number; quantity: number; placed?: boolean }[]
  /** The shipping options of the last create or update, each with the rate id it was given; the first is the one selected. */
  options: { id: string; amount: number }[]
  /** The shipping details an update set: the name and the address fields, as sent. */
  shipTo: { name: string; address: Record<string, string> } | null
  /** The rate id the customer picked (a completion's `rate`), or null: the first option, as Stripe selects it. */
  selectedId?: string | null
  /** A tax amount that replaces the one the fake works out (a completion's `taxCents`). */
  taxOverride?: number
  /** Made with allow_promotion_codes=true: only then does it take a code. */
  allowsCodes?: boolean
  /** The code applied to it (/__fake/apply): a percentage off the lines, and the promotion code it came by. */
  discount?: { percentOff: number; promotion: string } | null
}
/** The one coupon the fake knows: a promotion code is made only under it. */
export const FAKE_COUPON = 'fake-welcome-10'
/** A promotion code the fake made, as GET /__fake/promotions lists it. */
export type FakePromotion = { id: string; code: string; coupon: string; expiresAt: number | null; maxRedemptions: number | null; active: boolean; metadata: Record<string, string> }
/** A refund the fake made, as GET /__fake/refunds lists it: the payment, the cents, the idempotency key it came with (null with none) and the order in its metadata. */
export type FakeRefund = { id: string; intent: string; amount: number; key: string | null; orderId: string | null }
/** An event the fake delivered: its id and type, the session it is about, and the status its endpoint answered (0: no answer). */
export type FakeEvent = { id: string; type: string; session: string; status: number }
/** Where the fake's own events go, the secret they are signed with, their ids' prefix, and when they are delivered. */
type Sending = { to: string; secret: string; prefix: string; when: 'at_create' | 'held' }
type State = {
  calls: FakeCall[]
  sessions: Map<string, Held>
  sending: Sending | null
  /** Events made and not yet delivered, oldest first. */
  waiting: { id: string; type: string; session: string; body: string }[]
  sent: FakeEvent[]
  /** The delivery under way, if any: deliveries go one after another, so a session made `at_create` is made after all of them. */
  delivering: Promise<unknown>
  create: 'ok' | 'error' | 'nosecret' | 'unselected'
  expire: 'ok' | 'error'
  /** `error`: refuse before applying; `after`: apply, then answer 500 (Stripe took it, the answer is lost). */
  update: 'ok' | 'error' | 'after'
  /** `refuse`: an update that sets an address is refused as Stripe refusing the address itself. */
  address: 'ok' | 'refuse'
  tax: 'active' | 'pending' | 'error'
  registration: boolean
  made: number
  /** Shipping rates made so far: each update's options get new ids. */
  rates: number
  /** The API version the app's last call came at (its Stripe-Version header): what the fake's own events say they are at. */
  version: string | null
  /** `error`: a session read (GET) answers 500, which the app's Stripe client does not retry. */
  read: 'ok' | 'error'
  /** The promotion codes made, oldest first. */
  promotions: FakePromotion[]
  /** `error`: a promotion code call answers 500. */
  promotion: 'ok' | 'error'
  /** The payments held, by PaymentIntent: what was taken, what of it is refunded, and the order its charge names. */
  payments: Map<string, { amount: number; refunded: number; orderId: string | null; method: PaidWith }>
  /** The refunds made, oldest first. */
  refunds: FakeRefund[]
  /** The first answer given each idempotency key of a refund call, with the form it came with. */
  kept: Map<string, { form: string; status: number; body: unknown }>
  /** What a refund call answers next. */
  refund: 'ok' | 'disputed' | 'balance' | 'permission' | 'approval' | 'error' | 'pending'
  /** The refunds asked for that wait for a reviewer (`refund: 'approval'`), oldest first: each as its call sent it. */
  approvals: { intent: string; amount: number; key: string | null; orderId: string | null }[]
}

const STATUSES: readonly Status[] = ['open', 'complete', 'expired']
const SESSION_PATH = /^\/v1\/checkout\/sessions\/(cs_[A-Za-z0-9_]+)(\/expire)?$/
/** The only place the fake posts an event to: this machine. */
const LOCAL_ENDPOINT = /^http:\/\/127\.0\.0\.1:\d{1,5}\//

function fresh(): State {
  return { calls: [], sessions: new Map(), sending: null, waiting: [], sent: [], delivering: Promise.resolve(), create: 'ok', expire: 'ok', update: 'ok', address: 'ok', tax: 'active', registration: true, made: 0, rates: 0, version: null, read: 'ok', promotions: [], promotion: 'ok', payments: new Map(), refunds: [], approvals: [], kept: new Map(), refund: 'ok' }
}

function reply(response: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  response.writeHead(status, { 'content-type': 'application/json', 'request-id': 'req_fake', ...headers })
  response.end(JSON.stringify(body))
}

/**
 * The fake's tax rule, on a session with automatic tax: 10.25% of
 * - every line that names a tax location, whatever the address (a pickup's lines: the studio is in California), and
 * - the other lines and the shipping, for a California ship-to address only.
 * Nothing otherwise. So a shipping option on a session with no address (a pickup) is not taxed here: real Stripe
 * taxes it by the card's billing ZIP (seen on the sandbox, 2026-12-22), and the fake holds no card. A charge that
 * must be taxed at the studio has to be a line that names it.
 */
const CALIFORNIA_RATE = 0.1025

function sessionOf(id: string, held: Held) {
  const subtotal = held.lines.reduce((sum, line) => sum + line.amount * line.quantity, 0)
  const selected = held.selectedId === null ? null : (held.options.find((option) => option.id === held.selectedId) ?? held.options[0] ?? null)
  const shipping = selected?.amount ?? 0
  // A code applied on the page: a percentage off the lines and nothing off the shipping; the tax is on what is left
  const discount = held.discount ? Math.round((subtotal * held.discount.percentOff) / 100) : 0
  const taxed = subtotal - discount + shipping
  // The lines that name a place, after their share of the discount (all of it when every line names one, as a pickup's do)
  const placedLines = held.lines.reduce((sum, line) => sum + (line.placed ? line.amount * line.quantity : 0), 0)
  const placed = subtotal > 0 ? Math.round(((subtotal - discount) * placedLines) / subtotal) : 0
  const byAddress = held.shipTo?.address.state === 'CA'
  const tax = held.taxOverride ?? (held.automaticTax ? Math.round((byAddress ? taxed : placed) * CALIFORNIA_RATE) : 0)
  const shippingTax = tax > 0 && taxed > 0 && (byAddress || held.taxOverride !== undefined) ? Math.round((tax * shipping) / taxed) : 0
  return {
    id,
    object: 'checkout.session',
    status: held.status,
    ui_mode: held.uiMode,
    url: null,
    client_secret: held.clientSecret,
    return_url: held.returnUrl,
    // As Stripe sends it once the tax is worked out for an address
    automatic_tax: { enabled: held.automaticTax, status: held.automaticTax && held.shipTo ? 'complete' : null },
    expires_at: held.expiresAt,
    metadata: held.metadata,
    client_reference_id: held.reference,
    permissions: held.serverOnly ? { update_shipping_details: 'server_only' } : null,
    // Before the discount, as Stripe's is; the total is after it
    amount_subtotal: subtotal,
    amount_total: taxed + tax,
    total_details: { amount_discount: discount, amount_shipping: shipping, amount_tax: tax },
    allow_promotion_codes: held.allowsCodes ? true : null,
    // As an event and an update's answer were seen to carry one (2026-12-20): no coupon, the promotion code as an id
    discounts: held.discount ? [{ coupon: null, promotion_code: held.discount.promotion }] : [],
    shipping_options: held.options.map((option) => ({ shipping_amount: option.amount, shipping_rate: option.id })),
    // The shipping is taxed too: its share of the tax is in `amount_tax` and in `amount_total`, as Stripe's is (the spike's 6200 gave 636 and 6836)
    shipping_cost: selected ? { amount_subtotal: selected.amount, amount_tax: shippingTax, amount_total: selected.amount + shippingTax, shipping_rate: selected.id } : null,
    // The address as Stripe holds it: every part present, a line 2 that was not given null
    collected_information: held.shipTo ? { shipping_details: { name: held.shipTo.name, address: { line1: null, line2: null, city: null, state: null, postal_code: null, country: null, ...held.shipTo.address } } } : null,
  }
}

/** The values of `<list>[n]<rest>` keys in a form, by n: `line_items[0][quantity]` under ('line_items', '[quantity]'). */
function indexed(form: URLSearchParams, list: string, rest: string): Map<number, string> {
  const found = new Map<number, string>()
  for (const [key, value] of form) {
    if (!key.startsWith(`${list}[`) || !key.endsWith(rest)) continue
    const at = key.slice(list.length + 1, key.length - rest.length - 1)
    if (/^\d+$/.test(at) && key === `${list}[${at}]${rest}`) found.set(Number(at), value)
  }
  return found
}

/** The `metadata[key]=value` pairs a form sends. */
function metadataOf(form: URLSearchParams): Record<string, string> {
  return Object.fromEntries([...form].flatMap(([key, value]) => {
    const named = /^metadata\[([^\]]+)\]$/.exec(key)
    return named ? [[named[1], value]] : []
  }))
}

/** The lines a form sends (`line_items[n][price_data][unit_amount]` and `[quantity]`), in their order; null when it sends none. */
function linesOf(form: URLSearchParams): Held['lines'] | null {
  const amounts = indexed(form, 'line_items', '[price_data][unit_amount]')
  if (amounts.size === 0) return null
  const quantities = indexed(form, 'line_items', '[quantity]')
  const places = indexed(form, 'line_items', '[price_data][product_data][tax_details][performance_location]')
  return [...amounts].sort(([a], [b]) => a - b).map(([at, amount]) => ({ amount: Number(amount), quantity: Number(quantities.get(at) ?? 1), ...(places.has(at) ? { placed: true } : {}) }))
}

/** The shipping options a form sends, each given a new rate id; `[]` when it clears them (`shipping_options=`); null when it names none. */
function optionsOf(state: State, form: URLSearchParams): Held['options'] | null {
  const amounts = indexed(form, 'shipping_options', '[shipping_rate_data][fixed_amount][amount]')
  if (amounts.size === 0) return form.get('shipping_options') === '' ? [] : null
  return [...amounts].sort(([a], [b]) => a - b).map(([, amount]) => {
    state.rates += 1
    return { id: `shr_fake${state.rates}_${Math.random().toString(36).slice(2, 10)}`, amount: Number(amount) }
  })
}

/** The shipping details a form sends (`collected_information[shipping_details][name]` and `[address][…]`), or null with none. */
function shipToOf(form: URLSearchParams): Held['shipTo'] {
  const prefix = 'collected_information[shipping_details]'
  const name = form.get(`${prefix}[name]`)
  const address: Record<string, string> = {}
  for (const [key, value] of form) {
    const field = /^\[address\]\[([a-z0-9_]+)\]$/.exec(key.startsWith(prefix) ? key.slice(prefix.length) : '')
    if (field) address[field[1]] = value
  }
  return name === null && Object.keys(address).length === 0 ? null : { name: name ?? '', address }
}

/**
 * `checkout.session.expired` for a session just expired, waiting to be delivered: the session as its event carries
 * it, unpaid. `version` is the API version the event says it is at: the one the expire call itself came at (the
 * SDK's `Stripe-Version` header, so the app's pinned STRIPE_API_VERSION in stripe.ts, with no copy kept here).
 */
function expiredEvent(state: State, sending: Sending, id: string, held: Held, version: string | null) {
  const event = {
    id: `${sending.prefix}${state.waiting.length + state.sent.length + 1}x${Math.random().toString(36).slice(2, 10)}`,
    object: 'event',
    api_version: version,
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type: 'checkout.session.expired',
    data: { object: { ...sessionOf(id, held), mode: 'payment', payment_status: 'unpaid', currency: 'usd', payment_intent: null, amount_total: null } },
  }
  state.waiting.push({ id: event.id, type: event.type, session: id, body: JSON.stringify(event) })
}


/** Queues an event of any type for delivery (the same endpoint, signature and id prefix as the expiry events). */
function queueEvent(state: State, sending: Sending, type: string, about: string, object: unknown, version: string | null = null): string {
  const event = {
    id: `${sending.prefix}${state.waiting.length + state.sent.length + 1}x${Math.random().toString(36).slice(2, 10)}`,
    object: 'event',
    api_version: version,
    created: Math.floor(Date.now() / 1000),
    livemode: false,
    pending_webhooks: 1,
    request: null,
    type,
    data: { object },
  }
  state.waiting.push({ id: event.id, type, session: about, body: JSON.stringify(event) })
  return event.id
}

/**
 * A session paid: `complete`, and its `checkout.session.completed` event as a paid elements session carries it. The
 * numbers are the session's own (sessionOf) unless the completion replaces them, to make a wrong amount.
 */
function complete(state: State, sending: Sending, id: string, held: Held, asked: Record<string, unknown>): { event: string; intent: string } {
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  const whole = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined)
  if (asked.rate === 'second') held.selectedId = held.options[1]?.id ?? held.options[0]?.id ?? null
  else if (asked.rate === 'none') held.selectedId = null
  const tax = whole(asked.taxCents)
  if (tax !== undefined) held.taxOverride = tax
  const shipping = whole(asked.shippingCents)
  const subtotal = whole(asked.subtotalCents)
  const base = sessionOf(id, held)
  const intent = text(asked.intent) ?? `pi_fake${state.made}_${Math.random().toString(36).slice(2, 10)}`
  held.status = 'complete'
  const taken = {
    amount_subtotal: subtotal ?? base.amount_subtotal,
    total_details: { ...base.total_details, amount_shipping: shipping ?? base.total_details.amount_shipping },
    shipping_cost: base.shipping_cost && shipping !== undefined ? { ...base.shipping_cost, amount_subtotal: shipping, amount_total: shipping + base.shipping_cost.amount_tax } : base.shipping_cost,
  }
  const total = taken.amount_subtotal - taken.total_details.amount_discount + taken.total_details.amount_shipping + taken.total_details.amount_tax
  const object = {
    ...base,
    ...taken,
    status: 'complete',
    // A paid session's tax was worked out, address or none (a pickup's has none: its lines name the studio)
    automatic_tax: { enabled: held.automaticTax, status: held.automaticTax ? 'complete' : null },
    mode: 'payment',
    payment_status: text(asked.paymentStatus) ?? 'paid',
    currency: text(asked.currency) ?? 'usd',
    payment_intent: intent,
    amount_total: total,
    // As a card payment's: no name field on the form (null), and the address Stripe keeps is the country and ZIP
    customer_details: { email: asked.email === null ? null : (text(asked.email) ?? 'fake.customer@example.com'), name: text(asked.name) ?? null, address: { country: 'US', postal_code: '94110', city: null, line1: null, line2: null, state: null } },
  }
  // A part made unreadable on request: a string where an object (or a number) belongs, as a broken payload would hold
  for (const key of Array.isArray(asked.broken) ? asked.broken : []) {
    if (typeof key === 'string' && key in object) (object as Record<string, unknown>)[key] = key === 'amount_total' || key === 'payment_intent' ? null : 'broken by the spec'
  }
  const type = asked.type === 'checkout.session.async_payment_succeeded' ? asked.type : 'checkout.session.completed'
  // The payment exists from here on, so it can be refunded (POST /v1/refunds)
  if (object.payment_status === 'paid' && !state.payments.has(intent)) state.payments.set(intent, { amount: total, refunded: 0, orderId: held.metadata.order_id ?? held.reference, method: 'card' })
  return { event: queueEvent(state, sending, type, id, object, state.version), intent }
}

/** A refund or a dispute for a payment intent: the charge it is about carries the order id the session set (payment_intent_data.metadata). */
function chargeEvent(state: State, sending: Sending, asked: Record<string, unknown>): string {
  const intent = String(asked.intent)
  const orderId = typeof asked.orderId === 'string' ? asked.orderId : null
  const amount = typeof asked.amount === 'number' ? asked.amount : 50_000
  const tail = Math.random().toString(36).slice(2, 10)
  if (asked.type === 'dispute') {
    return queueEvent(state, sending, 'charge.dispute.created', intent, { id: `du_fake${tail}`, object: 'dispute', currency: 'usd', amount, charge: `ch_fake${tail}`, payment_intent: intent, status: 'needs_response' }, state.version)
  }
  const refunded = typeof asked.refunded === 'number' ? asked.refunded : amount
  return queueEvent(state, sending, 'charge.refunded', intent, {
    id: `ch_fake${tail}`, object: 'charge', currency: 'usd', amount, amount_refunded: refunded, refunded: refunded >= amount, payment_intent: intent, metadata: orderId === null ? {} : { order_id: orderId },
  }, state.version)
}

/** Stripe's signature header for a body (docs.stripe.com/webhooks, "verify manually"): t=<seconds>,v1=<HMAC-SHA256 of "t.body">. */
function signatureOf(body: string, secret: string): string {
  const at = Math.floor(Date.now() / 1000)
  return `t=${at},v1=${createHmac('sha256', secret).update(`${at}.${body}`).digest('hex')}`
}

/** Delivers every event waiting, oldest first, each answered before the next (and after any delivery under way); what this call delivered. */
function deliverWaiting(state: State): Promise<FakeEvent[]> {
  const run = state.delivering.then(async () => {
    const sending = state.sending
    const delivered: FakeEvent[] = []
    while (sending && state.waiting.length > 0) {
      const { body, ...event } = state.waiting.shift()!
      const status = await fetch(sending.to, { method: 'POST', body, headers: { 'content-type': 'application/json', 'stripe-signature': signatureOf(body, sending.secret) } }).then((answer) => answer.status, () => 0)
      const sent = { ...event, status }
      state.sent.push(sent)
      delivered.push(sent)
    }
    return delivered
  })
  state.delivering = run.catch(() => {})
  return run
}
const inADay = () => Math.floor(Date.now() / 1000) + 24 * 60 * 60
/** Stripe Tax's settings as GET /v1/tax/settings answers them (docs.stripe.com/api/tax/settings/retrieve). */
const taxSettingsOf = (status: 'active' | 'pending') => ({
  object: 'tax.settings',
  defaults: { tax_behavior: null, tax_code: 'txcd_10000000' },
  head_office: status === 'active' ? { address: { country: 'US', state: 'CA', city: null, line1: null, line2: null, postal_code: null } } : null,
  livemode: false,
  status,
  status_details: status === 'active' ? { active: {} } : { pending: { missing_fields: ['head_office'] } },
})
const missing = { error: { type: 'invalid_request_error', code: 'resource_missing', message: 'No such checkout.session' } }
const failing = { error: { type: 'api_error', message: 'The fake Stripe was told to fail.' } }

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', (chunk: string) => {
      body += chunk
      if (body.length > 1_000_000) request.destroy()
    })
    request.on('end', () => resolve(body))
    request.on('error', reject)
  })
}

async function control(state: State, request: IncomingMessage, path: string, body: string, response: ServerResponse): Promise<boolean> {
  if (request.method === 'GET') {
    const read = path === '/__fake/requests' ? state.calls : path === '/__fake/events' ? state.sent : path === '/__fake/promotions' ? state.promotions : path === '/__fake/refunds' ? state.refunds : path === '/__fake/approvals' ? state.approvals.map(({ intent, amount }) => ({ intent, amount })) : path === '/__fake/sessions' ? [...state.sessions].map(([id, held]) => ({ id, status: held.status })) : null
    if (read) reply(response, 200, read)
    return read !== null
  }
  if (request.method !== 'POST') return false
  const asked = (body ? JSON.parse(body) : {}) as Record<string, unknown>
  if (path === '/__fake/reset') {
    Object.assign(state, fresh())
  } else if (path === '/__fake/events') {
    const { to, secret, prefix, when } = asked
    if (typeof to !== 'string' || !LOCAL_ENDPOINT.test(to) || typeof secret !== 'string' || secret === '' || typeof prefix !== 'string' || prefix === '' || (when !== 'at_create' && when !== 'held')) {
      reply(response, 400, { error: 'to (http://127.0.0.1:<port>/…), secret, prefix and when (at_create, held)' })
      return true
    }
    state.sending = { to, secret, prefix, when }
  } else if (path === '/__fake/complete' || path === '/__fake/charge') {
    const sending = state.sending
    if (!sending) {
      reply(response, 400, { error: 'set /__fake/events first: an event needs somewhere to go' })
      return true
    }
    if (path === '/__fake/charge') {
      if (typeof asked.intent !== 'string' || (asked.type !== 'refund' && asked.type !== 'dispute')) {
        reply(response, 400, { error: 'type (refund, dispute) and intent' })
        return true
      }
      reply(response, 200, { event: chargeEvent(state, sending, asked) })
      return true
    }
    const held = typeof asked.id === 'string' ? state.sessions.get(asked.id) : undefined
    if (typeof asked.id !== 'string' || !held || held.status !== 'open') {
      reply(response, 400, { error: 'id of an open session' })
      return true
    }
    reply(response, 200, complete(state, sending, asked.id, held, asked))
    return true
  } else if (path === '/__fake/apply') {
    const held = typeof asked.id === 'string' ? state.sessions.get(asked.id) : undefined
    if (!held) {
      reply(response, 404, { error: 'id of a session the fake holds' })
      return true
    }
    if (held.status !== 'open') {
      reply(response, 400, { error: 'id of an open session' })
      return true
    }
    // As Stripe: a session not made to take promotion codes refuses one
    if (!held.allowsCodes && asked.force !== true) {
      reply(response, 400, { error: 'the session does not take promotion codes (allow_promotion_codes was not sent); force applies one all the same' })
      return true
    }
    // As Stripe: a code that was switched off is refused (one the fake does not hold is taken as given: a Dashboard code)
    if (state.promotions.some((one) => one.id === asked.promotion && !one.active) && asked.force !== true) {
      reply(response, 400, { error: 'that promotion code was switched off' })
      return true
    }
    const percentOff = typeof asked.percentOff === 'number' && asked.percentOff > 0 && asked.percentOff <= 100 ? asked.percentOff : 10
    held.discount = { percentOff, promotion: typeof asked.promotion === 'string' && asked.promotion !== '' ? asked.promotion : 'promo_fakeApplied' }
  } else if (path === '/__fake/hold') {
    if (typeof asked.id !== 'string' || !/^promo_[A-Za-z0-9_]+$/.test(asked.id) || typeof asked.code !== 'string' || asked.code === '' || state.promotions.some((one) => one.id === asked.id)) {
      reply(response, 400, { error: 'id (promo_…, not one held already) and code' })
      return true
    }
    state.promotions.push({ id: asked.id, code: asked.code, coupon: FAKE_COUPON, expiresAt: null, maxRedemptions: null, active: true, metadata: {} })
  } else if (path === '/__fake/payment') {
    const whole = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0
    const method = asked.method === undefined ? 'card' : PAID_WITH.find((one) => one === asked.method)
    if (typeof asked.intent !== 'string' || !/^pi_[A-Za-z0-9_]+$/.test(asked.intent) || !whole(asked.amount) || (asked.refunded !== undefined && !whole(asked.refunded)) || method === undefined) {
      reply(response, 400, { error: 'intent (pi_…), amount and, if any, refunded, in whole cents; method, if any, card, link or us_bank_account' })
      return true
    }
    state.payments.set(asked.intent, { amount: asked.amount as number, refunded: (asked.refunded as number | undefined) ?? 0, orderId: typeof asked.orderId === 'string' ? asked.orderId : null, method })
  } else if (path === '/__fake/deliver') {
    reply(response, 200, { sent: await deliverWaiting(state) })
    return true
  } else if (path === '/__fake/answer') {
    if (asked.create === 'ok' || asked.create === 'error' || asked.create === 'nosecret' || asked.create === 'unselected') state.create = asked.create
    if (asked.expire === 'ok' || asked.expire === 'error') state.expire = asked.expire
    if (asked.update === 'ok' || asked.update === 'error' || asked.update === 'after') state.update = asked.update
    if (asked.address === 'ok' || asked.address === 'refuse') state.address = asked.address
    if (asked.read === 'ok' || asked.read === 'error') state.read = asked.read
    if (asked.promotion === 'ok' || asked.promotion === 'error') state.promotion = asked.promotion
    if (asked.refund === 'ok' || asked.refund === 'disputed' || asked.refund === 'balance' || asked.refund === 'permission' || asked.refund === 'approval' || asked.refund === 'error' || asked.refund === 'pending') state.refund = asked.refund
    if (asked.tax === 'active' || asked.tax === 'pending' || asked.tax === 'error') state.tax = asked.tax
    if (typeof asked.registration === 'boolean') state.registration = asked.registration
  } else if (path === '/__fake/sessions') {
    if (typeof asked.id !== 'string' || !STATUSES.includes(asked.status as Status)) {
      reply(response, 400, { error: 'id and status (open, complete, expired)' })
      return true
    }
    const held = state.sessions.get(asked.id)
    const status = asked.status as Status
    state.sessions.set(asked.id, held ? { ...held, status } : { status, clientSecret: `${asked.id}_secret_fakeInvented`, returnUrl: null, automaticTax: false, expiresAt: inADay(), metadata: {}, reference: null, uiMode: 'embedded_page', serverOnly: false, lines: [], options: [], shipTo: null })
  } else if (path === '/__fake/approve') {
    // A reviewer answers every request waiting. Approved, "the action completes automatically": the refund is made
    // as its call asked for it (one that no longer fits what is left is dropped, as a refund that fails)
    const waiting = state.approvals
    state.approvals = []
    if (asked.deny !== true) {
      for (const one of waiting) {
        const payment = state.payments.get(one.intent)
        if (payment && one.amount <= payment.amount - payment.refunded) makeRefund(state, one.intent, payment, one.amount, one.key, one.orderId)
      }
    }
  } else {
    return false
  }
  reply(response, 200, { ok: true })
  return true
}

/** A promotion code as Stripe answers one (docs.stripe.com/api/promotion_codes/object), the parts the app reads and a few more. */
function promotionOf(made: FakePromotion) {
  return {
    id: made.id, object: 'promotion_code', active: made.active, code: made.code, promotion: { type: 'coupon', coupon: made.coupon }, customer: null,
    expires_at: made.expiresAt, max_redemptions: made.maxRedemptions, times_redeemed: 0, metadata: made.metadata, livemode: false,
  }
}

/** The promotion code calls: a code made under the one coupon, the codes of a text listed, and a code switched off by its id. */
function promotions(state: State, request: IncomingMessage, path: string, query: URLSearchParams, body: string, response: ServerResponse) {
  const noRetry = { 'stripe-should-retry': 'false' }
  if (state.promotion === 'error') return reply(response, 500, failing, noRetry)
  if (request.method === 'GET' && path === '/v1/promotion_codes') {
    // The codes of a text, in any case, active or not unless `active` says
    const code = (query.get('code') ?? '').toLowerCase()
    const active = query.get('active')
    const data = state.promotions.filter((one) => (code === '' || one.code.toLowerCase() === code) && (active === null || String(one.active) === active)).map(promotionOf)
    return reply(response, 200, { object: 'list', url: '/v1/promotion_codes', has_more: false, data })
  }
  if (request.method !== 'POST') return reply(response, 404, { error: { type: 'invalid_request_error', message: 'The fake Stripe has no such route.' } })
  const form = new URLSearchParams(body)
  if (path !== '/v1/promotion_codes') {
    // POST /v1/promotion_codes/:id: only `active` is read
    const held = state.promotions.find((one) => one.id === path.slice('/v1/promotion_codes/'.length))
    if (!held) return reply(response, 404, { error: { type: 'invalid_request_error', code: 'resource_missing', param: 'promotion_code', message: 'The fake Stripe: no such promotion code.' } })
    // As Stripe: a code switched off is not switched on again
    if (form.get('active') === 'true' && !held.active) return reply(response, 400, { error: { type: 'invalid_request_error', code: null, param: null, message: 'The fake Stripe: that code cannot be made active again.' } })
    if (form.get('active') === 'false') held.active = false
    return reply(response, 200, promotionOf(held))
  }
  const coupon = form.get('promotion[coupon]') ?? ''
  const code = form.get('code') ?? ''
  if (form.get('promotion[type]') !== 'coupon' || coupon !== FAKE_COUPON) {
    return reply(response, 400, { error: { type: 'invalid_request_error', code: 'resource_missing', param: 'promotion[coupon]', message: 'The fake Stripe: no such coupon.' } })
  }
  // As Stripe was seen to (2026-12-20): one ACTIVE code of a text per account, whatever its case, refused with a 400
  // that carries no code and no param, only words
  if (code === '' || state.promotions.some((one) => one.active && one.code.toLowerCase() === code.toLowerCase())) {
    return reply(response, 400, { error: { type: 'invalid_request_error', code: null, param: null, message: 'The fake Stripe: that code cannot be made.' } })
  }
  const whole = (value: string | null) => (value !== null && /^\d+$/.test(value) ? Number(value) : null)
  const made: FakePromotion = { id: `promo_fake${state.promotions.length + 1}`, code, coupon, expiresAt: whole(form.get('expires_at')), maxRedemptions: whole(form.get('max_redemptions')), active: true, metadata: metadataOf(form) }
  state.promotions.push(made)
  return reply(response, 200, promotionOf(made))
}

/** Makes a refund of a payment the fake holds, and queues its `charge.refunded` as Stripe sends one for every refund of a charge: the charge with its total refunded so far. */
function makeRefund(state: State, intent: string, payment: { amount: number; refunded: number; orderId: string | null }, amount: number, key: string | null, orderId: string | null): FakeRefund {
  payment.refunded += amount
  const made: FakeRefund = { id: `re_fake${state.refunds.length + 1}_${Math.random().toString(36).slice(2, 10)}`, intent, amount, key, orderId }
  state.refunds.push(made)
  if (state.sending) {
    queueEvent(state, state.sending, 'charge.refunded', intent, {
      id: `ch_fake${intent.slice(-8)}`, object: 'charge', currency: 'usd', amount: payment.amount, amount_refunded: payment.refunded, refunded: payment.refunded >= payment.amount, payment_intent: intent,
      metadata: payment.orderId === null ? {} : { order_id: payment.orderId },
    }, state.version)
  }
  return made
}

/** Answers one Stripe call. */
/**
 * POST /v1/refunds, as docs.stripe.com/api/refunds/create and /api/idempotent_requests document it: the first answer
 * given an idempotency key is kept once the call ran (a refund, a refusal, a 500) and repeated for that key, marked
 * replayed; what is refused before anything runs (a key without the permission, a payment that does not exist) is not.
 */
function refund(state: State, request: IncomingMessage, body: string, response: ServerResponse) {
  const noRetry = { 'stripe-should-retry': 'false' }
  const header = request.headers['idempotency-key']
  const key = typeof header === 'string' && header !== '' ? header : null
  const before = key === null ? undefined : state.kept.get(key)
  if (before) {
    if (before.form !== body) return reply(response, 400, { error: { type: 'idempotency_error', message: 'The fake Stripe: this key was used for another request.' } }, noRetry)
    return reply(response, before.status, before.body, { ...noRetry, 'idempotent-replayed': 'true' })
  }
  if (state.refund === 'permission') return reply(response, 403, { error: { type: 'invalid_request_error', message: 'The fake Stripe: this key may not make refunds.' } }, noRetry)
  const form = new URLSearchParams(body)
  const intent = form.get('payment_intent') ?? ''
  const payment = state.payments.get(intent)
  if (!payment) return reply(response, 404, { error: { type: 'invalid_request_error', code: 'resource_missing', param: 'payment_intent', message: 'No such payment_intent' } }, noRetry)
  /** The call ran: its answer is the key's from now on. */
  const answer = (status: number, answered: unknown) => {
    if (key !== null) state.kept.set(key, { form: body, status, body: answered })
    return reply(response, status, answered, noRetry)
  }
  if (state.refund === 'error') return answer(500, failing)
  if (state.refund === 'disputed') return answer(400, { error: { type: 'invalid_request_error', code: 'charge_disputed', message: 'The fake Stripe: the charge is disputed.' } })
  if (state.refund === 'balance') return answer(400, { error: { type: 'invalid_request_error', code: 'balance_insufficient', message: 'The fake Stripe: the balance is too low.' } })
  const left = payment.amount - payment.refunded
  if (left <= 0) return answer(400, { error: { type: 'invalid_request_error', code: 'charge_already_refunded', message: 'The fake Stripe: the charge has already been refunded.' } })
  const amount = form.has('amount') ? Number(form.get('amount')) : left
  if (!Number.isInteger(amount) || amount <= 0 || amount > left) return answer(400, { error: { type: 'invalid_request_error', param: 'amount', message: 'The fake Stripe: more than is left on the charge.' } })
  const orderId = form.get('metadata[order_id]')
  if (state.refund === 'approval') {
    // An agent-tagged key under Stripe's approval rule: nothing is made, the ask waits for a reviewer. Not kept for the key
    if (state.approvals.some((one) => one.intent === intent && one.amount === amount)) {
      return reply(response, 400, { error: { type: 'invalid_request_error', message: 'There is already an approval request waiting to be reviewed by an administrator for this action.' } }, noRetry)
    }
    state.approvals.push({ intent, amount, key, orderId })
    return reply(response, 403, { error: { type: 'invalid_request_error', code: 'approval_required', message: 'The fake Stripe: this action requires approval.' } }, noRetry)
  }
  const made = makeRefund(state, intent, payment, amount, key, orderId)
  // A card's refund, and Link's, is answered `succeeded`; a bank debit's is on its way (`pending`) for days
  return answer(200, {
    id: made.id, object: 'refund', amount, currency: 'usd', payment_intent: intent, charge: `ch_fake${intent.slice(-8)}`,
    status: state.refund === 'pending' || payment.method === 'us_bank_account' ? 'pending' : 'succeeded', destination_details: { type: payment.method },
    metadata: orderId === null ? {} : { order_id: orderId }, created: Math.floor(Date.now() / 1000),
  })
}

async function stripe(state: State, request: IncomingMessage, path: string, query: URLSearchParams, body: string, response: ServerResponse) {
  const noRetry = { 'stripe-should-retry': 'false' }
  if (path === '/v1/promotion_codes' || path.startsWith('/v1/promotion_codes/')) return promotions(state, request, path, query, body, response)
  if (request.method === 'POST' && path === '/v1/refunds') return refund(state, request, body, response)
  if (request.method === 'POST' && path === '/v1/checkout/sessions') {
    // As Stripe was seen to: the expiry event of the session just closed lands while its replacement is being made
    if (state.sending?.when === 'at_create') await deliverWaiting(state)
    if (state.create === 'error') return reply(response, 500, failing, noRetry)
    const form = new URLSearchParams(body)
    const serverOnly = form.get('permissions[update_shipping_details]') === 'server_only'
    // As Stripe: "can only be set to `server_only` when `shipping_address_collection` is enabled"
    if (serverOnly && ![...form.keys()].some((key) => key.startsWith('shipping_address_collection['))) {
      return reply(response, 400, { error: { type: 'invalid_request_error', param: 'permissions[update_shipping_details]', message: 'The fake Stripe: server_only needs shipping_address_collection.' } })
    }
    state.made += 1
    const id = `cs_test_fake${state.made}_${Math.random().toString(36).slice(2, 10)}`
    const held: Held = {
      status: 'open',
      clientSecret: state.create === 'nosecret' ? null : `${id}_secret_fake${Math.random().toString(36).slice(2, 10)}`,
      returnUrl: form.get('return_url'),
      automaticTax: form.get('automatic_tax[enabled]') === 'true',
      expiresAt: Number(form.get('expires_at') ?? inADay()),
      // metadata[key]=value pairs, as sent
      metadata: metadataOf(form),
      reference: form.get('client_reference_id'),
      uiMode: form.get('ui_mode') ?? 'embedded_page',
      serverOnly,
      lines: linesOf(form) ?? [],
      options: optionsOf(state, form) ?? [],
      shipTo: null,
      allowsCodes: form.get('allow_promotion_codes') === 'true',
      discount: null,
      // Left out, the first option is the one selected (sessionOf); `unselected` makes a session with none on its total
      ...(state.create === 'unselected' ? { selectedId: null } : {}),
    }
    state.sessions.set(id, held)
    return reply(response, 200, sessionOf(id, held))
  }
  if (request.method === 'GET' && (path === '/v1/tax/settings' || path === '/v1/tax/registrations')) {
    if (state.tax === 'error') return reply(response, 500, failing, noRetry)
    if (path === '/v1/tax/settings') return reply(response, 200, taxSettingsOf(state.tax))
    const data = state.registration ? [{ id: 'taxreg_fake1', object: 'tax.registration', country: 'US', country_options: { us: { state: 'CA', type: 'state_sales_tax' } }, status: 'active' }] : []
    return reply(response, 200, { object: 'list', url: '/v1/tax/registrations', has_more: false, data })
  }
  const match = SESSION_PATH.exec(path)
  if (!match) return reply(response, 404, { error: { type: 'invalid_request_error', message: 'The fake Stripe has no such route.' } })
  const [, id, expire] = match
  const held = state.sessions.get(id)
  if (expire && request.method === 'POST') {
    if (state.expire === 'error') return reply(response, 500, failing, noRetry)
    if (!held) return reply(response, 404, missing)
    if (held.status !== 'open') return reply(response, 400, { error: { type: 'invalid_request_error', message: 'Only Checkout Sessions with a status of open can be expired.' } })
    held.status = 'expired'
    if (state.sending) {
      const version = request.headers['stripe-version']
      expiredEvent(state, state.sending, id, held, typeof version === 'string' && version !== '' ? version : null)
    }
    return reply(response, 200, sessionOf(id, held))
  }
  if (!expire && request.method === 'GET' && state.read === 'error') return reply(response, 500, failing, noRetry)
  if (!expire && request.method === 'GET') return held ? reply(response, 200, sessionOf(id, held)) : reply(response, 404, missing)
  if (!expire && request.method === 'POST') {
    if (state.update === 'error') return reply(response, 500, failing, noRetry)
    if (!held) return reply(response, 404, missing)
    if (held.status !== 'open') return reply(response, 400, { error: { type: 'invalid_request_error', message: 'The fake Stripe: only an open Checkout Session can be updated.' } })
    const form = new URLSearchParams(body)
    const shipTo = shipToOf(form)
    // As Stripe: "To update `shipping_details`, permissions[update_shipping_details] of the Checkout Session must be set to `server_only`."
    if (shipTo && !held.serverOnly) {
      return reply(response, 400, { error: { type: 'invalid_request_error', param: 'collected_information[shipping_details]', message: 'The fake Stripe: shipping_details needs server_only.' } })
    }
    if (shipTo && state.address === 'refuse') {
      return reply(response, 400, { error: { type: 'invalid_request_error', code: 'customer_tax_location_invalid', param: 'collected_information[shipping_details][address]', message: 'The fake Stripe: that address cannot be taxed.' } })
    }
    const lines = linesOf(form)
    const options = optionsOf(state, form)
    if (lines) held.lines = lines
    // As Stripe: an update's metadata is merged into the session's, and a key posted empty is unset
    for (const [key, value] of Object.entries(metadataOf(form))) {
      if (value === '') delete held.metadata[key]
      else held.metadata[key] = value
    }
    // An address with no options is taken, as real Stripe takes it: the app must never send one
    if (shipTo) held.shipTo = shipTo
    if (options) held.options = options
    if (state.update === 'after') return reply(response, 500, failing, noRetry)
    return reply(response, 200, sessionOf(id, held))
  }
  return reply(response, 404, { error: { type: 'invalid_request_error', message: 'The fake Stripe has no such route.' } })
}

/** Starts the fake on 127.0.0.1:`port` (0: any free port). Resolves once it listens; rejects if the port is taken. */
export function startFakeStripe(port: number): Promise<Server> {
  const state = fresh()
  const server = createServer((request, response) => {
    const { pathname: path, searchParams: query } = new URL(request.url ?? '/', 'http://127.0.0.1')
    readBody(request)
      .then(async (body) => {
        if (path.startsWith('/__fake/')) {
          if (!(await control(state, request, path, body, response))) reply(response, 404, { error: 'no such control' })
          return
        }
        // A read's query (the promotion codes list) is recorded as its form: a GET has no body
        state.calls.push({ method: request.method ?? '', path, form: [...new URLSearchParams(body), ...query] })
        const version = request.headers['stripe-version']
        if (typeof version === 'string' && version !== '') state.version = version
        await stripe(state, request, path, query, body, response)
      })
      .catch(() => reply(response, 400, { error: 'unreadable request' }))
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}
