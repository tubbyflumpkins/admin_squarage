---
name: storefront
description: Use when changing the website checkout's server side in admin (POST /api/store/checkout and its shipping route, the checkouts row, the frozen cart, the Stripe session on the site's own page, shipping offers and the rate source, the flat test rate), or when adding a rate source, a custom link's checkout or the webhook that turns a paid checkout into an order
---

# Storefront: the website's checkout

The website sells through admin. Its server calls two routes here with the feed's bearer secret; admin prices the cart, keeps it in a `checkouts` row and owns the one Stripe session the customer pays on the site's own page (Checkout Sessions, `ui_mode: 'elements'`). The design is `docs/superpowers/specs/2026-12-15-storefront-design.md`; its "Settled after the builder check" section wins over the rest. The product feed and photo addresses are in the products skill; Stripe's keys, the webhook and the fake Stripe are in the payments skill.

Built so far: the start call and the shipping call (a cart, by address or pickup). Not built: the webhook that makes the order from a paid checkout, the status call, a custom link's checkout (`source.kind: 'link'` answers 422 `invalid` in `start.ts`, where it will start), the carriers.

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
```

## The row and its one session

- **A checkout is a row, not an order.** `kind: 'cart'`, `status: 'open'`, minted `order_id` and `project_id` (no order or project row exists until payment), a `status_token` (24 random bytes, url-safe), the frozen `lines`, `subtotal_cents`, `delivery`, the contact, `expires_at` four hours on. The session carries `client_reference_id` and `metadata.order_id` (the order id) and `metadata.checkout_id`.
- **Prices come from the catalog.** The cart sends variant ids and quantities. A `unitCents` beside a line only says "the price changed"; it is never used. Changes are named: `gone` (missing, off the website, not for sale), `price`, `quantity` (clamped to 1 to 99). The same variant twice is one line.
- **Every change is the row, then Stripe, then Stripe's answer stored.** The Neon HTTP driver holds no lock across a Stripe call, so each write is compare-and-set on `updated_at` read as text (the marker). A lost write answers `retry` before anything is asked of Stripe. Any other writer of `checkouts` must move `updated_at` too.
- **Reuse is keyed on the row.** An open row whose session is open and has the fingerprint a request built now would have: unchanged lines ask nothing of Stripe but a read; changed lines update `line_items` in place (the whole array is sent again). A changed delivery, or a changed tax switch, cannot be updated in place: the session is expired and one of the other shape is made on the same row, so the client secret changes (`replaceSession`). The fingerprint lives in the session's metadata; there is no column for it.
- **An id that is not this cart's open checkout starts a new one** (unknown, expired, another kind, its session gone), and says nothing of the row named. A completed row, or a session Stripe says is complete, answers 409 `closed` with the status token, because the caller named that checkout.
- **Two calls for one checkout take turns** inside one server instance (`createTurns`, kept on `globalThis` for both routes). Across instances the marker decides.

## Shipping

- **An address is never written without an offer.** A session with an address and no shipping option can be paid with no shipping charged (seen on the sandbox). So `shippingPart` builds both, `updateSession` refuses an address alone before any call, and one update carries `collected_information.shipping_details` and `shipping_options` together. Each update gives new rate ids and selects the first; the answer and the stored `offers` use those ids, and the totals are Stripe's numbers.
- **No rates.** A row that never had an address: the session is left alone, `{ options: [], problem: 'no_rates' }`. A row that had one: the session is expired and replaced, the stored address and offers cleared, and the answer carries the new `clientSecret`. The same happens when a changed cart cannot be priced to the stored address.
- **Changed lines with a stored address** are quoted again and go to Stripe in the same update as the lines.
- **A rate source** implements `RateSource.quote(lines, address)` and answers drafts or `no_rates`; a failure is `no_rates`, never the customer's address at fault. Ordering and the cap of five are `orderOffers`. Add the carriers in `src/shipping/` and choose the source in `checkoutLive.ts`.
- **The flat test rate** (`STORE_TEST_FLAT_RATE_CENTS`, whole cents) is the only source so far: one carrier offer, "Standard shipping (test)". Unset or not a number: off. Always off in production (`VERCEL_ENV=production`), whatever it holds. Until the carriers exist a delivery in production finds no rates.
- **`checkouts.offers`** holds an object `{ options, selectedId, totals }` (the schema's TypeScript annotation says an array; the code reads and writes it with raw SQL and zod).

## Answers

Start: 200 with every field of the design's answer plus `publishableKey`; 401 `unauthorized`; 422 `invalid` (the body, a link, under 50 cents or past an order's limit) or `empty`; 409 `closed`; 429 and 503 `retry`. Shipping: 200 `{ options, selectedId, totals }` or `no_rates`; 422 `address` with `fields`; 409 `pickup`, `expired`, `closed`. `STORE_SITE_URL` unset is 503 with one log line naming it. A pickup with no `STRIPE_TAX_PICKUP_LOCATION` is refused with `retry`, tax on or off. Limits (in memory, per instance): 30 starts a minute per customer address (`X-Store-Client-IP`, else the caller), 12 shipping calls a minute per checkout and 30 per address, 30 wrong secrets a minute per caller.

## Never logged

A key, a client secret, a status token, a session's address, a customer's name, email, phone or address. A log line names a checkout by its id, a session by its last 6 characters, and a failure by `typeAndCodeOf` (the error's class, Stripe's type and code), never its message. The client secret is in the 200 body and nowhere else. `expectCleanLogs` asserts it in the unit tests.

## Environment

`STORE_API_SECRET` (the bearer secret, shared with the feed), `STORE_SITE_URL` (the site's origin: the session's return address is `<origin>/checkout/done?t=<status token>`), `STORE_TEST_FLAT_RATE_CENTS` (development only), `STORE_PHOTO_ORIGIN` and `PHOTO_BACKUP` (a frozen line's photo, as the feed), and the payments skill's Stripe variables (the publishable key is sent to the site in the start call's answer).

## Tests

Units: `src/store/freeze.test.ts`, `start.test.ts`, `shipping.test.ts`, `checkoutRows.test.ts`, `src/payments/elementsSession.test.ts`, `src/shipping/rates.test.ts`, and the own-page parts of `src/payments/stripe.test.ts` and `scripts/fakeStripe.test.ts`. The browser run: `tests/e2e/checkout.spec.ts`, on the tests' database and the fake Stripe; the main e2e server has the flat test rate, the second has none, so one spec sees both `no_rates` cases. The fake accepts an address with no options on purpose: our code is what prevents it, and the tests prove our code never sends one.
