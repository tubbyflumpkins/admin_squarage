---
name: payments
description: Use when working on Stripe in the admin (the payment link, the customer's /pay page, the checkout, the webhook, the Settings Stripe card, an order's payment states), when testing payments locally or on a preview, or when taking payments live. Holds the flow, the states, where each thing lives, the traps and the going-live runbook.
---

# Payments (Stripe)

Customers pay an order through a link. Stripe's hosted Checkout takes the money (card, and ACH Direct Debit when the Settings switch is on); card data never touches admin (no card field, no Stripe.js, no publishable key). Only the webhook marks an order paid by Stripe. The details of each piece are in the `orders` skill: this file is the map, the traps and the runbook. **Test keys only.** The owner's sandbox test key is in `.env.local` since 2026-12-15: never read it out, and no test or script uses it (the browser run sets its own invented key). The app ran once against that sandbox on 2026-12-15, without the CLI (the runbook's "Proven so far"); what is still owed is listed there.

Where the detail lives (pointed to, not copied): the Payment link card, the actions, the open-session rule, the customer's page, Pay, the stray payment and the Money card are in the orders skill's "Stripe: the payment link and the open session"; the webhook's events, outcomes, bank payments, refunds and tasks are in its "Stripe: the webhook". The Settings card and its two switches are in the `settings` skill.

## The flow

1. An admin opens an order and presses Get payment link (`createPayLink`): a token on the order, shown as `<NEXTAUTH_URL>/pay/<token>`.
2. The customer opens it (`/pay/[token]`, public): the order's lines and total, one Pay button.
3. Pay (`POST /pay/<token>/checkout`) builds a Checkout Session from the order (`sessionRequest`), stores its id on the order, and answers 303 to `checkout.stripe.com`.
4. The customer pays at Stripe and comes back to `/pay/<token>?note=back` ("We are confirming your payment").
5. Stripe posts events to `POST /api/stripe/webhook` (public; the signature over the raw body is the gate).
6. `checkout.session.completed` paid, or `async_payment_succeeded`, pays the order through `payOrder`: the same statement as Mark paid, via `stripe`, due after the lead time, with its build tasks.
7. A card payment is `paid` at once. A bank payment is `completed` unpaid first: the order reads Payment clearing until `async_payment_succeeded` (paid) or `async_payment_failed` (unpaid again, one task for a person).
8. A refund (`charge.refunded`) is recorded and shown, never acted on: a person decides in Stripe. A dispute is recorded and adds one task for a person ("Stripe dispute: order #N"); nothing else changes.
9. Every event is one batch with its `stripe_events` row, safe twice. Order mostly does not matter, with one exception: a refund or dispute that arrives before its payment's event was recorded finds no order (`no_order`) and is not on the order when the payment lands (Traps). A completed (unpaid) arriving after its session's success or failure is `stale` and writes nothing.
10. Anything that changes what a customer would pay closes the open session first (below).

## The states of an order

`orderStatus` (`src/orders/rules.ts`) and the columns behind it:

- **Unpaid**: no `paid_day`. May hold `pay_token` (a link) and `stripe_session_id` (an open Checkout). An expired session or a card decline leaves no payment id (a decline sends no checkout event at all). While Stripe holds money of an unpaid order (a stray payment not all refunded, a `no_items` one say) no link is made or used ("Stripe holds a payment for this order. Refund it in Stripe first."; the customer's page is the closed one and Pay makes no session), so a new payment never writes over the stray.
- **Payment clearing**: unpaid with `payment_pending_at` set. Set by completed-unpaid; cleared by `async_payment_failed` (of the stored payment), by paying (Stripe's success, or Mark paid by hand: `payOrder` clears it), and by **Stop waiting** (a quiet button beside Mark paid, asked first: "Stop waiting for this bank payment? If it arrives later, the order is still marked paid."; `stopWaitingForPayment` clears that column alone, so a late success still pays and a late failure is still recorded). The session id is cleared when it is set. A clearing order is not deleted, and neither is one whose payment someone stopped waiting for (it still holds a payment id that has taken nothing: `stripePaymentWaiting`); Cancel it instead. Once that payment fails its id is cleared and Delete works again.
- **To make / Delivered**: paid (`paid_via` `stripe`: `stripe_payment_intent_id`, `stripe_paid_cents`, `stripe_paid_at`). Paid by `completed` paid or `async_payment_succeeded` only. While Stripe holds money of an order (taken, not all refunded: `stripeHolds`) it is not marked not paid after all ("Stripe took this payment. Refund it in Stripe first.") nor deleted ("Stripe holds a payment for this order. Cancel it instead."; also refused while it holds a payment id that has taken nothing yet: `stripeKeepsOrder`); each rule is in its statement's WHERE too.
- **Refunded**: paid by Stripe and `refunded_cents` covers all `stripe_paid_cents`. Builds stay on the Schedule; nothing is cancelled for it. Refunded in full, Not paid after all is allowed; it keeps the Stripe columns (a late event of that payment then finds it, `already_paid`), and a new payment (a new link, by card or bank) replaces them whole: `pendingBatch` and `setPaidSession` clear what was taken, when and refunded when the payment differs from the stored one. A late refund of the old payment then matches no order.
- **Cancelled**: refuses paying and a link. A payment that still lands is a stray: said in red on the Money card. Its menu offers only Delete, and only while it is not paid and Stripe holds no payment for it; otherwise it has no menu.
- **Moves**: Get/New/Turn off link (token), Pay (session), the webhook (paid, clearing, refund), Mark paid (by hand; closes the session first), Not paid after all and Stop waiting (by hand; they leave the session alone: a paid or clearing order has none), Cancel.

`stripe_events` rows carry an outcome: `paid`, `paid_differs`, `already_paid`, `paid_by_hand`, `cancelled`, `no_items`, `paid_twice`, `pending`, `failed`, `expired`, `refunded`, `disputed`, `no_order`, `stale`, `ignored`, `live_outside_production`, `test_in_production` (`src/payments/payment.ts`).

## Where things live

```
src/payments/stripe.ts          the ONLY importer of `stripe`: payments() (createSession, expireSession), taxReadiness(), eventReader(), paymentsMode, clientOptions (key guard, STRIPE_API_BASE), STRIPE_API_VERSION
src/payments/refusal.ts         refusalOf (pure): a failed Stripe call for a log line (kind, type, code, param, HTTP status; never the message)
src/payments/session.ts         sessionRequest (pure): line items, shipping, tax (PRODUCT_TAX_CODE on each line with tax on), 23-hour expiry, return addresses
src/payments/checkout.ts        Pay's logic (compare-and-set), isCheckoutAddress; route in src/app/pay/[token]/checkout/route.ts
src/payments/close.ts           closeOpenSession / closeFirst: expire the stored session before a write
src/payments/queries.ts, view.ts, PayPage.tsx, payWords.ts   the customer's page (src/app/pay/[token]/)
src/payments/events.ts          effectOf: what an event means (pure, zod); orderNamed; objectIdOf
src/payments/webhook.ts, statements.ts, payment.ts   the webhook's batches, its SQL, outcomes and person tasks
src/app/api/stripe/webhook/route.ts   the route (public)
src/payments/actions.ts, PayLinkCard.tsx, links.ts, CustomLinksCard.tsx   link actions and card; labs' customer links (orders skill)
src/payments/StripeCard.tsx     Settings' Payments card (mode, two switches, unmatched count; with a key set: a missing signing secret, the last message from Stripe, messages from the wrong mode: webhookHealth in queries.ts; under the tax switch, Stripe Tax's readiness)
src/payments/limits.ts          the page's and Pay's rate limits (in memory, per server instance)
src/payments/site.ts            siteBaseUrl: NEXTAUTH_URL, the one base for every link and return address
scripts/stripeImports.ts        enforces "only stripe.ts imports stripe" (in npm run check)
scripts/fakeStripe.ts, tests/e2e/fakeStripe.ts, tests/e2e/stripeEvents.ts, scripts/e2eEnv.ts   the browser run's stand-in
tests/e2e/pay.spec.ts (customer's page, and the whole walk at its end), webhook.spec.ts, paylink.spec.ts
migrations/0004_*.sql           orders' Stripe columns, stripe_events
```

Environment: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `NEXTAUTH_URL`; `VERCEL_ENV` is Vercel's; `STRIPE_API_BASE` is the tests' (below). Names only here, never values.

## Traps

- **Only the webhook marks an order paid by Stripe.** The `/pay` return address pays nothing. Mark paid by hand is the other way, and it closes the session first.
- **Close the open session before any change to what a customer would pay** (a line, shipping, tax, paying by hand, cancel, delete, the link actions, and an email or delivery change): `closeFirst`, then the write through `writeClosedOrder` / `sendClosedOrder`, never `writeOrder` alone. The driver (Neon HTTP) holds no lock across a call to Stripe, so the write is compare-and-set: right after the order's lock comes `sessionGuard`, which stops the whole batch by a deliberate division by zero (Postgres 22012) if the stored session is no longer the one closed ("This order changed. Try again."). `orders.updated_at` is the marker Pay compares before it keeps a new session.
- **The event row does the same for a repeated event**: `recordEvent` divides by the rows it inserted, so a second delivery fails the batch with 22012, nothing written, answered 200. A real 22012 from any other statement in those batches would read the same; nothing else divides.
- **A batch holds exactly one deliberate division.** The action (or the webhook) tells which guard fired by which batch it sent (`sessionGuard`, `recordEvent`, `newOrderPaid`): never add a second division to a batch that has one. A new condition goes into the existing guard's count or into the statement's own WHERE.
- **Two public routes face Stripe's side**: `/pay/[token]` (page and checkout) and `/api/stripe/webhook`, each file's first line `// public: <reason>` (`verify-guards`). They are the only two Stripe-facing public routes, among the public ones `src/auth/paths.ts` lists (`/login`, `/api/auth`, the email-capture subscribe route and the static prefixes are public too). Never add another without the same line and a spec.
- **The key guard.** Outside production a key not starting `sk_test_` or `rk_test_` throws before any call (`clientOptions`, `stripe.ts`). **In production nothing in code refuses a live key (or any key); keeping live keys off every other environment, and off Production until the owner says, is a rule for people.** `paymentsMode` is `off` (no key), `test`, `live` (`sk_live_`/`rk_live_`) or `invalid` (anything else set, such as a publishable key or a typo: payments are off, the Settings card says so).
- **Production cannot show a test payment going paid.** On Production (`VERCEL_ENV` is `production`) a test event is recorded `test_in_production` and pays nothing (`apply` in `webhook.ts`), and a live event anywhere else is `live_outside_production`. So a test key on Production proves nothing: the payments are tested locally and on the preview, and Production takes live keys and its live endpoint together.
- **`STRIPE_API_BASE`** points the SDK at the browser run's fake. It is honoured only for `http://127.0.0.1:<port>`, with a test key, and never when `VERCEL_ENV` is `production`. Never set it anywhere that is deployed.
- **Only `src/payments/stripe.ts` imports `stripe`**; `scripts/stripeImports.ts` fails `npm run check` otherwise, and refuses `@stripe/*`. Everything else takes the `Payments` interface, so every unit test stands Stripe in.
- **This API version (`2026-11-18.endive`) takes `allowed_payment_method_types`**, not `payment_method_types`. Stripe's reference calls it a filter on the payment methods Stripe works out as eligible. Against the real sandbox (2026-12-15) it did not act as a plain filter of the Dashboard's settings: a session asking for `us_bank_account` while ACH Direct Debit was off and unavailable in the payment method configuration was accepted, and Stripe's page showed a "US bank account" option. Whether such a payment completes is unproven. Decide the bank switch together with the Dashboard's ACH setting, and test a bank payment before live.
- **Stripe's page offers more than the allowed list.** Even on a card-only session (`['card']`) the hosted page offered Apple Pay (a card wallet: it pays as a card), "Pay securely with Link", Link's bank payment ("Bank $5 back") and "Klarna, Powered by Link", because they are on in the account's payment method settings. Switching them off there is the owner's choice. How those payments arrive (paid at once, or `completed` unpaid then `async_payment_*`, which the handler takes as clearing) is unproven.
- **A session lasts 23 hours** (Stripe's most is 24). A customer coming back later presses Pay again and gets a fresh one.
- **The 303 goes only to `checkout.stripe.com`** (`isCheckoutAddress`). Any other address, or a custom checkout domain at Stripe, makes Pay answer "try again". Wanting a custom domain means changing that check first.
- **A session names its order only when `metadata.order_id` equals `client_reference_id` and the currency is USD** (`orderNamed`). A Dashboard Payment Link can set the reference but not the metadata, so its payment matches no order (counted on the Settings card).
- **The wrong mode is recorded and changes nothing**: a live event outside production (`live_outside_production`), a test event in production (`test_in_production`), under the id `wrong-mode:<event id>`, so it never stands in for the right server's delivery of the same event (two servers on one database). Settings counts them ("N messages came from the wrong mode."). If the Dashboard shows an event delivered and nothing happened, look at `stripe_events` first.
- **Never give a Stripe key to a server on the production database unless it is Production.** The webhook finds an order by its id alone and the mode guard keys on `VERCEL_ENV`, not the database: a test-key server on the production database marks real orders paid from test payments.
- **An order whose checkout completed at Stripe but whose event never arrived** (the endpoint down past Stripe's retries, or a wrong signing secret) answers every edit, hand mark, cancel, delete and link action with "This order is being paid right now. Try again in a minute." for good. Recovery: fix the endpoint (Settings' Payments card says a missing secret and when Stripe last wrote; a bad signature logs one fixed line), then resend the event from the Stripe Dashboard (Workbench, Events, the event, Resend).
- **Stripe Tax that did not come back `complete`** leaves the typed tax on the order, so the order reads "Stripe took other than the total" (`paid_differs`) when Stripe charged its own.
- **Stripe Tax needs Stripe's tax settings complete first.** While the tax settings' `status` is `pending` (the sandbox's was, `missing_fields: ["head_office"]`), Stripe refuses every session asking for automatic tax (400, `invalid_request_error`, no code, no param), so every Pay would say "That did not work". So Settings reads `taxReadiness()` (`GET /v1/tax/settings` and `GET /v1/tax/registrations?status=active`, on the Settings page only) and says under the switch "Stripe Tax is not set up yet. Add your business address in Stripe.", "Stripe has no tax registration. No tax would be charged." (Stripe then takes every session and charges $0), or "Could not check Stripe Tax.". `saveStripeTax` refuses turning it on while not set up ("Stripe Tax is not set up yet. Add your business address in Stripe first.") and allows it with no registration, with no key and when the read failed; turning it off always works. The sandbox needs a head office address and a California registration. Its default product tax code was `txcd_10000000` (electronically supplied services), so with tax on the app sends its own on every product line: `PRODUCT_TAX_CODE`, `txcd_99999999` "General - Tangible Goods" (`session.ts`); the shipping rate keeps `txcd_92010001`. The checkout's log line for a session not made names the refusal's kind, type, code, param and HTTP status (`refusalOf`), never Stripe's message.
- **A pickup is taxed at the customer's billing address, not the studio's** (no shipping address is collected for a pickup, so Stripe uses the billing address). Not solved: the owner's decision (a performance location on each line, Stripe Tax off for pickups, or accept the rule: the proof round's report, "Pickup tax: the options").
- **With payments on, `NEXTAUTH_URL` must be set**, or an order holding a link fails to render (`payLinkOf` builds the address on it).
- **Requests to Stripe wait 10 seconds and are tried once more** (`STRIPE_TIMEOUT_MS`, `STRIPE_RETRIES` in `stripe.ts`; the SDK's own are 80 seconds and two more). A Stripe that does not answer reads as unreachable to the order writers and "That did not work" to Pay.
- **Refunds are recorded, not acted on.** A refund event never lowers `refunded_cents` (it takes the charge's total refunded, never lower; an older event is `stale`; a failed refund does not lower it). A new payment that replaces the order's old one (paid again after Not paid after all) sets it to nothing: the old payment's refunds are not the new one's. A refund or dispute that arrives before its payment is recorded finds no order: it is `no_order`, not on the Settings count (that counts payments), and the refund must be entered by looking at the payment in Stripe. **A Charge carries the order's id in `metadata.order_id`** (inherited from `payment_intent_data.metadata`, seen on real refunds), but the handler still matches refunds and disputes by the payment id alone; matching an early refund by that id is a parked design choice.
- **Tasks for a person are once per open task** (`PERSON_TASKS`: "Refund a Stripe payment", which is the stray-payment task (money Stripe took on an order paid by hand, cancelled, empty or paid twice) and not a response to `charge.refunded`; a failed bank payment; a dispute): the insert skips while the project has an open task of that title. Once it is ticked, the same trouble again (a second failed bank payment, a second dispute) adds a new one; a repeated event adds none.
- **The base address is `NEXTAUTH_URL`** (`src/payments/site.ts`), never the address a page was opened through, so an alias or a preview never reaches a customer. It must be the site's public address, since Stripe sends the customer back to it.
- **The app's rate limits count per server instance** (in memory), which is weak on Vercel: the firewall rule on `/pay/*` is the real limit. The webhook has no limiter on purpose (Stripe's retries must not be refused).
- **Never log a pay token, a session's address, a key, a signing secret, or a customer's name, email or address.** Name an order by its number, an event or session by the last 6 characters of its id. Drizzle's error text carries query parameters (the email among them): catch and log a fixed line or the error's name, never the message.
- Other facts the reviews left: an order can read paid at a total Stripe did not take (`paid_differs`: the money was taken, the Money card says both amounts); line titles an admin types are shown to the customer and to Stripe.

## Testing

- **Unit and browser tests never call Stripe.** Units pass a stand-in `Payments`; `npm run e2e` points the server at `scripts/fakeStripe.ts` (port 3102) with an invented test key (`scripts/e2eEnv.ts`) and signs its own events with an invented secret (`tests/e2e/stripeEvents.ts`, by Stripe's documented HMAC scheme). The 303 is read, never followed. Rows are `E2E pay: ` / `E2E webhook: ` / `E2E links: `, removed by the spec with their `stripe_events` rows.
- **`pay.spec.ts`'s last block walks the whole path** (link in the browser, the customer's page, Pay, a signed event, the order, the Schedule, the page) for a card, a bank payment cleared and one failed.
- **Locally against Stripe's sandbox** is the main test: the dev server at `http://127.0.0.1:3100` on the database copy, the sandbox's test key in `.env.local`, and the Stripe CLI forwarding events to it (not installed here; installing it is the owner's yes). The steps are runbook part B. Stripe's page: docs.stripe.com/webhooks, "Test locally without a registered URL". Notes:
  - `stripe listen --all-snapshot --forward-to 127.0.0.1:3100/api/stripe/webhook` (`--all-snapshot` because the handler reads snapshot events). It prints `Ready! Your webhook signing secret is 'whsec_…'`: that is the listen session's secret, for events from the sandbox the CLI is logged in to (test mode), and it goes in `.env.local` as `STRIPE_WEBHOOK_SECRET` by hand, never the Dashboard endpoint's. Restart the dev server after any `.env.local` change.
  - **API version.** Snapshot events take the shape of the API version they are sent at (docs.stripe.com/webhooks, "API versioning"), and the CLI's events may not be at `2026-11-18.endive`. The handler reads `collected_information.shipping_details` (this version's place for the shipping address). Without it the payment still pays: the address is empty, so the order's own is kept and nothing is filled. Other fields are checked with zod and an event missing one is `ignore`. A registered endpoint's version is chosen when it is created (the Dashboard asks for it for Snapshot, docs step 4): choose `2026-11-18.endive`. Whether the CLI can be held to a version was not confirmed: look at the `api_version` on the events the listen prints, and at the sandbox's default version in the Dashboard.
  - `stripe trigger` makes events for objects that name no order: they are recorded `no_order` and change nothing. To test an order use a real Pay press.
  - `NEXTAUTH_URL` locally must be the dev address so the link and Stripe's return come back to the same machine.
  - Test numbers (docs.stripe.com/testing): card `4242 4242 4242 4242` pays, `4000 0000 0000 0002` declines, `4000 0000 0000 0259` creates a dispute; any future expiry and any CVC. ACH (docs.stripe.com/payments/ach-direct-debit/accept-a-payment): routing `110000000`, account `000123456789` succeeds, `000111111113` fails as closed, `000222222227` insufficient funds, `000000000009` stays processing.
- **On the preview** (a second, later check): `*.vercel.app` does not load from the owner's network, so the preview's own pages cannot be used from his machine. Its endpoint is checked from Stripe's Event deliveries tab (a 2xx) and from the database copy. If the preview has Vercel deployment protection, Stripe's POST is stopped (3xx and 4xx count as failures) unless the endpoint address carries `?x-vercel-protection-bypass=<secret>` (Vercel's protection-bypass-automation page, "Other webhook services"). Treat that secret like a key: it lives in the Stripe endpoint's address and in Vercel, never in the repo. Do not run `vercel link`, `vercel env pull` or `vercel integration add` in this repo: they overwrite `.env.local`.
- **Production is not a test.** A test key on Production receives test events as `test_in_production` and pays nothing (see Traps). Production goes live in one step (part D).

## Going live: the owner's steps, in order

Each is one action by Dylan. No secret goes in the repo, a chat or a log. Parts A to C use the sandbox and test keys only.

**A. The account and the sandbox**

1. Create the Stripe account and give it the studio's business details.
2. Create a general sandbox (not the legacy test mode, which shares settings with live).
3. In the sandbox's payment method settings, switch on cards, and ACH Direct Debit if customers may pay by bank. Decide Link, Link's bank payment and Klarna (Stripe's page shows them whatever the app allows: Traps). For Stripe Tax, add the head office address and a California registration in the sandbox's Tax settings.
4. In the sandbox, create a secret key (`sk_test_`, or `rk_test_` for a restricted key, which needs only what the app calls: create, expire and read Checkout Sessions).

**B. A local test with the Stripe CLI** (on the dev server and the database copy; the orders made are test rows on the copy, deleted afterwards)

5. Install the Stripe CLI and run `stripe login`, choosing the sandbox.
6. Put the sandbox key in `STRIPE_SECRET_KEY` in `.env.local` by hand.
7. Run `stripe listen --all-snapshot --forward-to 127.0.0.1:3100/api/stripe/webhook` and leave it running.
8. Copy the `whsec_` it prints into `STRIPE_WEBHOOK_SECRET` in `.env.local` by hand.
9. Check `NEXTAUTH_URL` in `.env.local` is the dev address, then restart the dev server.
10. In Settings read the Payments card: it says Test mode, no line says the signing secret is missing, and nothing is said under the tax switch (step 3). Decide the two switches.
11. Pay a card order: an order with lines, Get payment link, open it, Pay, card `4242 4242 4242 4242`. Look at admin: the order is paid by Stripe today, its build tasks are on the Schedule and Home's To build card, the customer's page says paid, the listen terminal shows a 200 for each event.
12. Pay a bank order with the test account `000123456789` (needs the bank switch). Look at admin: Payment clearing, the link card says a bank payment is clearing, then paid.
13. Pay a bank order with the closed account `000111111113`. Look at admin: unpaid again, a task "A bank payment failed: order #N" in the order's project, and Pay works again.
14. Try the decline card `4000 0000 0000 0002`. Look at admin: nothing changes, the order stays unpaid.
15. Refund a paid order in full from the Dashboard, and another in part. Look at admin: the Money card shows Refunded, the header says Refunded for the full one, the builds stay on the Schedule.
16. Change a line on an order with an open link and open the link again. Look at admin and the page: the new total, and the old session expired in the Dashboard.
17. Read Settings: no payment "matched no order" from these tests. Delete the test orders.

**Proven so far** (2026-12-15, the owner's sandbox, without the CLI, at API version `2026-11-18.endive`): sessions made by `sessionRequest` were accepted in every shape tried (shipping, pickup, local delivery, long titles, a $0 line, no email, bank allowed), last 23 hours and live on `checkout.stripe.com`; expiring open, expired, complete and unknown sessions answers as `expireSession` says; a real card payment, its `checkout.session.completed` fetched from Stripe and posted signed to a local server, paid the order once (every field the handler reads present and shaped as expected; a second delivery a duplicate); a decline sent no checkout event and changed nothing; two real refunds (part, then the rest) were recorded and the order read Refunded; Not paid after all, a new link and a second card payment replaced the Stripe columns whole. Stripe Tax on was refused (the tax settings were pending): Settings now says so.

**Still owed**: bank payments clearing to paid and to failed, a bank dispute and microdeposits (ACH on first); how Link, Link's bank payment and Klarna through Link payments arrive, if left on; Stripe Tax with a head office, a California registration and the app's tax code (a real calculation, `automatic_tax.status: complete`, its tax used as the order's), and a pickup; a restricted key's permissions; a dispute (`4000 0000 0000 0259`); an out-of-order refund on real events; a wrong signing secret as Stripe's Dashboard shows it; the registered endpoint's own delivery (Stripe's signature, retries, its API version), with the CLI (part B) or the preview (part C); the admin actions through a signed-in session, and the Settings card against the sandbox.

**C. The preview's endpoint** (a later check; read from Stripe's delivery log and the database copy)

18. In the sandbox's Webhooks tab, Create an event destination: Your account, payload Snapshot, API version `2026-11-18.endive`, the preview's address plus `/api/stripe/webhook` (with the protection bypass query if the preview is protected), and exactly these six events (`src/payments/events.ts`): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`.
19. On Vercel, Preview environment, branch `rebuild`: set `STRIPE_SECRET_KEY` (the sandbox key), `STRIPE_WEBHOOK_SECRET` (this endpoint's own secret, not the CLI's) and `NEXTAUTH_URL` (the preview's address).
20. Redeploy the preview so the variables are read.
21. Make one payment as in step 11, from the dev server on this machine (as in part B: the preview's own pages do not load from the owner's network). The preview must be on the same database copy as the dev server (its `DATABASE_URL` the copy's), so the order it is told about is there. In the endpoint's Event deliveries tab the events show 2xx. Both the CLI and the endpoint receive each event and share the copy's `stripe_events`, so whichever comes second answers 200 and does nothing.

**D. Production, live** (a separate decision, on Dylan's word; the swap and these go in together)

22. In the live Dashboard switch on cards and ACH Direct Debit.
23. Create a live secret key.
24. Create the live endpoint: Snapshot, API version `2026-11-18.endive`, `https://<the site>/api/stripe/webhook`, the same six events.
25. On Vercel, Production only: set `STRIPE_SECRET_KEY` (live), `STRIPE_WEBHOOK_SECRET` (the live endpoint's) and `NEXTAUTH_URL` (the site's public address). No other environment ever holds a live key.
26. Redeploy Production.
27. Add the firewall rate limit on `/pay/*` (the swap checklist has the line).
28. Make one small real payment with a card, and look at admin: paid by Stripe, the build tasks, the page paid.
29. Refund it in the Dashboard and look at the Money card.
