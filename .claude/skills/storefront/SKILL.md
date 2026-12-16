---
name: storefront
description: Use when changing the website checkout's server side in admin (POST /api/store/checkout and its shipping route, the checkouts row, the frozen cart, the Stripe session on the site's own page, shipping offers and the rate source, the flat test rate), or when adding a rate source, a custom link's checkout or the webhook that turns a paid checkout into an order
---

# Storefront: the website's checkout

The website sells through admin. Its server calls two routes here with the feed's bearer secret; admin prices the cart, keeps it in a `checkouts` row and owns the one Stripe session the customer pays on the site's own page (Checkout Sessions, `ui_mode: 'elements'`). The design is `docs/superpowers/specs/2026-12-15-storefront-design.md`; its "Settled after the builder check" section wins over the rest. The product feed and photo addresses are in the products skill; Stripe's keys, the webhook and the fake Stripe are in the payments skill.

Built so far: the start call and the shipping call (a cart, by address or pickup), the webhook that makes the order from a paid checkout, and the status call. Not built: a custom link's checkout (`source.kind: 'link'` answers 422 `invalid` in `start.ts`, where it will start; a paid `link` row makes the webhook answer 500, nothing guessed), the carriers, the confirmation email's sending, labels.

## Files

```
src/store/freeze.ts          pure: a cart priced from the catalog rows and frozen (gone, price, quantity; merge; the photo)
src/store/checkout.ts        the shared types, the status token, the 4 hours
src/store/checkoutRows.ts    the checkouts row: read, insert, one compare-and-set write (raw SQL, zod on the way out)
src/store/checkoutCore.ts    what both calls share: deps, answers, limits, turns, replaceSession, quoteOffers
src/store/start.ts           POST /api/store/checkout, branch by branch (pure of the server)
src/store/shipping.ts        POST /api/store/checkout/<id>/shipping, and checkAddress
src/store/checkoutLive.ts    the real database, Stripe, settings and rate source behind the two handlers
src/store/checkoutFakes.ts   tests only: rows with the real compare-and-set rule, a recording Stripe, expectCleanLogs
src/payments/elementsSession.ts   pure: the session request (delivery and pickup shapes), the shipping update
src/payments/fingerprint.ts       elementsFingerprint: what cannot be updated in place
src/payments/stripe.ts            checkoutPayments(): create, read, update, expire (the only importer of stripe)
src/shipping/rates.ts        the seam: RateSource, OfferDraft, orderOffers (local delivery first, then price, five at most)
src/shipping/testFlatRate.ts the one source so far: a flat test rate
src/app/api/store/checkout/route.ts, .../[checkoutId]/shipping/route.ts   thin; each starts // public:
src/store/paidCheckout.ts    pure: what a checkout's session event says, the checks (row against paid session), the order's fields, the task words
src/store/paidStatements.ts  the SQL of one paid checkout (one batch), an expiry, a payment for no checkout
src/store/paidWebhook.ts     the glue the webhook calls for an event naming a checkout: read the row, check, send, read again if it changed
src/store/orderStatus.ts     pure + handler: the order's state, the answer's shape, the five-second session cache
src/store/orderStatusLive.ts the real database and Stripe behind it; src/app/api/store/order/[[...token]]/route.ts is thin
```

## The row and its one session

- **A checkout is a row, not an order.** `kind: 'cart'`, `status: 'open'`, minted `order_id` and `project_id` (no order or project row exists until payment), a `status_token` (24 random bytes, url-safe), the frozen `lines`, `subtotal_cents`, `delivery`, the contact, `expires_at` four hours on. The session carries `client_reference_id` and `metadata.order_id` (the order id) and `metadata.checkout_id`.
- **Prices come from the catalog.** The cart sends variant ids and quantities. A `unitCents` beside a line only says "the price changed"; it is never used. Changes are named: `gone` (missing, off the website, not for sale), `price`, `quantity` (clamped to 1 to 99). The same variant twice is one line.
- **Every change is the row, then Stripe, then Stripe's answer stored.** The Neon HTTP driver holds no lock across a Stripe call, so each write is compare-and-set on `updated_at` read as text (the marker). A lost write answers `retry` before anything is asked of Stripe. Any other writer of `checkouts` must move `updated_at` too.
- **Reuse is keyed on the row.** An open row whose session is open and has the fingerprint a request built now would have: unchanged lines ask nothing of Stripe but a read; changed lines update `line_items` in place (the whole array is sent again). A changed delivery, or a changed tax switch, cannot be updated in place: the session is expired and one of the other shape is made on the same row, so the client secret changes (`replaceSession`). The fingerprint lives in the session's metadata; there is no column for it.
- **An id that is not this cart's open checkout starts a new one** (unknown, expired, another kind, its session gone), and says nothing of the row named. A completed row, or a session Stripe says is complete, answers 409 `closed` with the status token, because the caller named that checkout.
- **The row is the truth: a session that disagrees with it is never left payable.** Stripe can apply a change whose answer never arrives. So every reuse reads the session and compares it with the row (`sessionVerdict` in `start.ts`): its subtotal against `subtotal_cents`, an address on it against the row's, its rate ids against the stored offers' ids. A disagreement is repaired in the same call by the row: lines sent again, and with an address on the row the offers quoted again, all in one update. A session holding an address or options the row has none of cannot be put back: it is expired and a new one made (new `clientSecret`). The shipping call's claim writes the address with `offers: null` before Stripe is asked ("an address is in flight, offers unknown"), so a later `no_rates` replaces the session, and the paid check of the webhook task must fail closed: a paid delivery whose `shipping_cost.shipping_rate` is not in the row's `offers` (or whose offers are null), or whose address differs from the row's `ship_to`, is a mismatch to flag, never an order from the row alone.
- **An emptied cart** on a known open checkout expires its session, ends the row and answers 422 `empty` (503 `retry`, row left open, if Stripe cannot be asked).
- **A replacement renews the four hours** (Stripe will not take a session ending within 30 minutes, and every start call prices from the catalog again): accepted.
- **Two calls for one checkout take turns** inside one server instance (`createTurns`, kept on `globalThis` for both routes). Across instances the marker decides.

## Shipping

- **An address is never written without an offer.** A session with an address and no shipping option can be paid with no shipping charged (seen on the sandbox). So `shippingPart` builds both, `updateSession` refuses an address alone before any call, and one update carries `collected_information.shipping_details` and `shipping_options` together. Each update gives new rate ids and selects the first; the answer and the stored `offers` use those ids, and the totals are Stripe's numbers.
- **No rates.** A row that never had an address: the session is left alone, `{ options: [], problem: 'no_rates' }`. A row that had one: the session is expired and replaced, the stored address and offers cleared, and the answer carries the new `clientSecret`. The same happens when a changed cart cannot be priced to the stored address.
- **Changed lines with a stored address** are quoted again and go to Stripe in the same update as the lines.
- **The shipping call reads the session first** and answers 409 `expired` when its fingerprint is not what a request built now would have (a tax switch changed since): the page starts again through the start call, which replaces it. Options are never written for a setting the session was not made with.
- **A refusal of the address itself** by Stripe (an invalid request naming `collected_information[shipping_details]`, or Stripe Tax's `customer_tax_location_invalid`) answers 422 `address` with `fields: ['address']`; the row takes back the address it held. Any other Stripe failure is `retry`. The address check also refuses control and zero-width characters and collapses spaces. Territories and military codes are refused as `state` (the owner's ruling: the 50 states and DC).
- **A rate source** implements `RateSource.quote(lines, address, signal)` and answers drafts or `no_rates`; a failure is `no_rates`, never the customer's address at fault. It has 8 seconds (`RATE_BUDGET_MS`): the signal aborts then, and a source that is too slow or throws is `no_rates`, logged once by the error's class. Ordering and the cap of five are `orderOffers`. Add the carriers in `src/shipping/` and choose the source in `checkoutLive.ts`.
- **The flat test rate** (`STORE_TEST_FLAT_RATE_CENTS`, whole cents) is the only source so far: one carrier offer, "Standard shipping (test)". Unset or not a number: off. Always off in production (`VERCEL_ENV=production`), whatever it holds. Until the carriers exist a delivery in production finds no rates.
- **`checkouts.offers`** holds an object `{ options, selectedId, totals }`, or null (the schema's annotation says so; the code reads and writes it with raw SQL and zod). `selectedId` is the rate Stripe named in its answer (null if it named none).

## The webhook: a paid checkout becomes an order

`src/payments/webhook.ts` hands every session event with `metadata.checkout_id` to `paidWebhook.ts` before anything else; a session without it takes the old `/pay` path, untouched. Events: `checkout.session.completed` and `async_payment_succeeded` (paid), `expired`, `async_payment_failed` and an unpaid completion (recorded `ignored`, nothing else).

- **One batch, every statement "if absent".** Lock the `checkouts` row (`for update`), guard that its `updated_at` is the marker the handler read (the checks were worked out from that read; a row that changed fails the batch with `22P02` and the handler reads again, three times, then 500), record the event with its outcome decided in SQL behind the lock, then only for `paid`/`paid_differs`: the project, the order (number the database's; `source: 'stripe'`, `channel: 'Website'`, paid fields as `/pay` sets them, `status_token`, `checkout_id`, `ship_to`, `address` text, `shipping_service`, Stripe's shipping, tax and paid cents), the lines from the frozen ones (`frozenLineName` as title; a deleted variant or product is inserted with its ids null), `payOrder` and the build tasks (`fromStock` lines are ready and make none), the checkout `completed`, one `order_emails` row `confirmation`/`queued` (nothing is sent here, ever; none at all when no valid email), and a task per check. `already_paid` (the order holds this payment) and `paid_twice` (another payment: the existing "Refund a Stripe payment" task) write nothing else. `no_checkout` records the event with a task naming the payment by its last six characters. Done whether the row is `open` or `expired`: money that arrived always makes its order.
- **Amounts are Stripe's.** The order's shipping, tax and `stripe_paid_cents` are the session's; its lines are the row's frozen ones. When the two disagree the Money card says "Stripe took X. The order's total is Y." (the existing difference line) and a task is raised.
- **The checks** are pure (`paidCheckout.ts`), each over (row, paid session), each failing one recording the money, making the order and raising its task (once per order while open; never a name or an address in a title):

| Flag | When | Task |
|---|---|---|
| `amount` | `amount_total - tax` is not the frozen subtotal + the stored offer named by `shipping_cost.shipping_rate` (0 for a pickup); an offer that cannot be found; currency not `usd` | Order #N was paid an amount that does not match its checkout. Check it before building. |
| `delivery_choice` | rate id is a stored offer but Stripe took another shipping amount | Order #N was paid without a known delivery choice. Check what was charged for shipping. |
| `delivery` | `ship`: rate id not among the stored `offers`, `offers` null ("address in flight"), no shipping taken, no row address, session address differs from `ship_to` (trimmed, case-insensitive, empty line 2 equal to none); `pickup`: shipping taken or an address on the session | Order #N: the paid delivery does not match the checkout. Check the address and shipping before building. The order then takes Stripe's address and shipping amount. |
| `lines` | Stripe's `amount_subtotal` is not the row's `subtotal_cents` (or absent) | Order #N: the paid amount does not match the checkout's lines. |
| `late` | the row was `expired` when its session was paid | Order #N was paid after its checkout expired. Check it before building. |
| `old_session` | the paid session is not the row's current one, or names another order | Order #N was paid through an old checkout session. Check the amount. |

  `amount`, `delivery_choice`, `delivery` and `lines` make the outcome `paid_differs`; `late` and `old_session` stay `paid`. Tax is never compared. Stored offers may carry `carrier` and `serviceToken` (task A3); they stay on the checkout row's `offers` (the order's `checkout_id` finds them) and are never sent to the browser: `orders` has no column for them.
- **Expiry.** `expired` closes the row only while it is `open`, the session is the row's current one, and its `expires_at` is past (five minutes of slack): a replacement renews the four hours before it expires the old session, and Stripe's event for that lands while the new session is still being kept. An old session's expiry, one after completion, or one early changes nothing (`ignored`). It never touches an order.
- **Early refund and dispute.** A refund whose charge's `metadata.order_id` names a checkout with no order yet waits as a refund for a payment does today (503, nothing written, Stripe sends it again, up to an hour) and applies once the order exists (`chargeOrderRead`'s `checkout_waiting`). A young dispute also waits while any open checkout with a session has no order (`checkout_paying`). A dispute that finds no order after that is recorded `no_order` with a task, "Stripe dispute with no order. Look at it in Stripe. Payment …xxxxxx.", in no project.
- **A payment for a checkout that does not exist**: `no_checkout`, task "A payment arrived for a checkout that does not exist. Look at it in Stripe. Payment …xxxxxx." A row this code cannot read, or of another kind (a link, task A5), or with no order id makes the webhook answer 500 and write nothing.
- **The webhook can only be tested on the tests' database**: the SQL runs in `tests/e2e/paidCheckout.spec.ts` (rows inserted, events signed with the run's secret) and `tests/e2e/storeOrder.spec.ts` (the whole path through the fake Stripe's `/__fake/complete`); `paidWebhook.test.ts` stands the database in.

## The status call

`GET /api/store/order/<statusToken>` (bearer, rate limited: 30 wrong secrets a minute per caller, 120 calls a minute per customer address, in memory). A token that is no token (not 32 url-safe characters, or an address with no segment or more than one: the route is an optional catch-all so Next's own HTML 404 never answers under it) is refused before any query, and a token that names nothing answers the same: 404 `{ "problem": "not_found" }`, JSON (the website reads a JSON 404 as "no such order", anything else as "no answer"). An order with the token (paid, refunded or cancelled; one never paid has nothing to show, so the 404): `{ state, number, lines, subtotalCents, discountCents, shippingCents, taxCents, totalCents, delivery, shipTo: { city, state } | null, shipments }`. A line is `{ title, variantTitle, quantity, unitCents, lineCents, imageSrc }` (the variant's title and photo come from the checkout's frozen line when the order's line is still that one), a shipment `{ carrier, trackingNumber, trackingUrl, status }`. **Never** the email, the phone, the name, the street, the ZIP, the payment, or an id but the order's number: the answer is built field by field and a test holds the key set. `totalCents` is the lines + shipping + tax - discount.

`state`: `refunded` when Stripe took money and all of it was refunded (before `cancelled`: an order both is shown refunded); `cancelled`; `delivered` when there is at least one shipment and every one has a delivered time or the status `delivered`; `shipped` when any shipment has a shipped time or a status of shipped, in transit, out for delivery or delivered; else `paid` (a label bought, a part refund, a pickup and a delivery in person are all `paid` until shipments or a later task say more).

A checkout with no order: the row `completed` is `confirming`; the row ended or past `expires_at` is `expired`, unless Stripe says its session is complete (a payment in the last moments: `confirming`); else Stripe is asked for the session's status (`complete` is `confirming`, anything else `open`), cached five seconds per checkout and, for a burst, once (the cache keeps the pending read: plain data, nothing on `globalThis`). A Stripe failure, or payments off, is 503 `{ problem: 'retry' }`. This call makes and changes nothing.

## Answers

Start: 200 with every field of the design's answer plus `publishableKey`; 401 `unauthorized`; 422 `invalid` (the body, a link, under 50 cents or past an order's limit) or `empty`; 409 `closed`; 429 and 503 `retry`. Shipping: 200 `{ options, selectedId, totals }` or `no_rates`; 422 `address` with `fields`; 409 `pickup`, `expired`, `closed`. `STORE_SITE_URL` unset is 503 with one log line naming it. A pickup with the tax switch on and no `STRIPE_TAX_PICKUP_LOCATION` is refused with `retry`; with it off a pickup session has no tax details at all. The site's server must send `X-Store-Client-IP` (the customer's address) on every call: without it every customer shares one bucket, the site's own address, so 30 starts and 30 shipping calls a minute are shared by all of them. The page must also post the address again after any `retry` from either call. Limits (in memory, per instance): 30 starts a minute per customer address (`X-Store-Client-IP`, else the caller), 12 shipping calls a minute per checkout and 30 per address, 30 wrong secrets a minute per caller.

## Never logged

A key, a client secret, a status token (the status call never logs one; the webhook names an event by its last six characters, an order by its number), a session's address, a customer's name, email, phone or address. A log line names a checkout and a session by the last 6 characters of their ids (a checkout's id is its holder's bearer), and a failure by `typeAndCodeOf` (the error's class, Stripe's type and code), never its message. The client secret is in the 200 body and nowhere else. `expectCleanLogs` asserts it in the unit tests.

## Environment

`STORE_API_SECRET` (the bearer secret, shared with the feed), `STORE_SITE_URL` (the site's origin: the session's return address is `<origin>/checkout/done?t=<status token>`), `STORE_TEST_FLAT_RATE_CENTS` (development only), `STORE_PHOTO_ORIGIN` and `PHOTO_BACKUP` (a frozen line's photo, as the feed), and the payments skill's Stripe variables (the publishable key is sent to the site in the start call's answer).

## Tests

Units: `src/store/freeze.test.ts`, `start.test.ts`, `shipping.test.ts`, `checkoutRows.test.ts`, `src/payments/elementsSession.test.ts`, `src/shipping/rates.test.ts`, and the own-page parts of `src/payments/stripe.test.ts` and `scripts/fakeStripe.test.ts`. The browser run: `tests/e2e/checkout.spec.ts`, on the tests' database and the fake Stripe; the main e2e server has the flat test rate, the second has none, so one spec sees both `no_rates` cases. The fake accepts an address with no options on purpose: our code is what prevents it, and the tests prove our code never sends one.

The webhook and the status call: units `src/store/paidCheckout.test.ts` (the checks, the order's fields, reading an event), `paidWebhook.test.ts` (the handler with the database stood in, the retry, the logs), `orderStatus.test.ts` (the states, the key set, the cache, the 404s); browser run `tests/e2e/paidCheckout.spec.ts` (the SQL on the tests' database: every check, the races, the expiry, the early refund, the orphan dispute) and `tests/e2e/storeOrder.spec.ts` (start, address, the fake pays, the webhook, the status call). An order made this way shows on the order page as any other: "Came from: Website", Delivery as "Shipping, Standard shipping (test)" (`orders.shipping_service`), the phone, the address text from the stored address, Stripe's shipping and tax in the Money card.
