---
name: payments
description: Use when working on Stripe in the admin (the payment link, the customer's /pay page, the checkout, the webhook, the Settings Stripe card, an order's payment states), when testing payments locally or on a preview, or when taking payments live. Holds the flow, the states, where each thing lives, the traps and the going-live runbook.
---

# Payments (Stripe)

Customers pay an order through a link. Stripe's hosted Checkout takes the money (card, and ACH Direct Debit when the Settings switch is on); card data never touches admin (no card field, no Stripe.js, no publishable key). Only the webhook marks an order paid by Stripe. The details of each piece are in the `orders` skill: this file is the map, the traps and the runbook. Nothing here has run against real Stripe yet: **there are test keys only, and none exist on the dev machine until the owner makes the account** (the runbook).

Where the detail lives (pointed to, not copied): the Payment link card, the actions, the open-session rule, the customer's page, Pay, the stray payment and the Money card are in the orders skill's "Stripe: the payment link and the open session"; the webhook's events, outcomes, bank payments, refunds and tasks are in its "Stripe: the webhook". The Settings card and its two switches are in the `settings` skill.

## The flow

1. An admin opens an order and presses Get payment link (`createPayLink`): a token on the order, shown as `<NEXTAUTH_URL>/pay/<token>`.
2. The customer opens it (`/pay/[token]`, public): the order's lines and total, one Pay button.
3. Pay (`POST /pay/<token>/checkout`) builds a Checkout Session from the order (`sessionRequest`), stores its id on the order, and answers 303 to `checkout.stripe.com`.
4. The customer pays at Stripe and comes back to `/pay/<token>?note=back` ("We are confirming your payment").
5. Stripe posts events to `POST /api/stripe/webhook` (public; the signature over the raw body is the gate).
6. `checkout.session.completed` paid, or `async_payment_succeeded`, pays the order through `payOrder`: the same statement as Mark paid, via `stripe`, due after the lead time, with its build tasks.
7. A card payment is `paid` at once. A bank payment is `completed` unpaid first: the order reads Payment clearing until `async_payment_succeeded` (paid) or `async_payment_failed` (unpaid again, one task for a person).
8. A refund (`charge.refunded`) and a dispute are recorded and shown, never acted on. A person decides in Stripe.
9. Every event is one batch with its `stripe_events` row, safe twice and in any order.
10. Anything that changes what a customer would pay closes the open session first (below).

## The states of an order

`orderStatus` (`src/orders/rules.ts`) and the columns behind it:

- **Unpaid**: no `paid_day`. May hold `pay_token` (a link) and `stripe_session_id` (an open Checkout).
- **Payment clearing**: unpaid with `payment_pending_at` set. Set by completed-unpaid; cleared by `async_payment_failed` (of the stored payment) and by paying. The session id is cleared when it is set.
- **To make / Delivered**: paid (`paid_via` `stripe`: `stripe_payment_intent_id`, `stripe_paid_cents`, `stripe_paid_at`). Paid by `completed` paid or `async_payment_succeeded` only.
- **Refunded**: paid by Stripe and `refunded_cents` covers all `stripe_paid_cents`. Builds stay on the Schedule; nothing is cancelled for it.
- **Cancelled**: refuses paying and a link. A payment that still lands is a stray: said in red on the Money card.
- **Moves**: Get/New/Turn off link (token), Pay (session), the webhook (paid, clearing, refund), Mark paid and Not paid after all (by hand; both close the session first), Cancel.

`stripe_events` rows carry an outcome: `paid`, `paid_differs`, `already_paid`, `paid_by_hand`, `cancelled`, `no_items`, `paid_twice`, `pending`, `failed`, `expired`, `refunded`, `disputed`, `no_order`, `stale`, `ignored`, `live_outside_production`, `test_in_production` (`src/payments/payment.ts`).

## Where things live

```
src/payments/stripe.ts          the ONLY importer of `stripe`: payments() (createSession, expireSession), eventReader(), paymentsMode, clientOptions (key guard, STRIPE_API_BASE), STRIPE_API_VERSION
src/payments/session.ts         sessionRequest (pure): line items, shipping, tax, 23-hour expiry, return addresses
src/payments/checkout.ts        Pay's logic (compare-and-set), isCheckoutAddress; route in src/app/pay/[token]/checkout/route.ts
src/payments/close.ts           closeOpenSession / closeFirst: expire the stored session before a write
src/payments/queries.ts, view.ts, PayPage.tsx, payWords.ts   the customer's page (src/app/pay/[token]/)
src/payments/events.ts          effectOf: what an event means (pure, zod); orderNamed; objectIdOf
src/payments/webhook.ts, statements.ts, payment.ts   the webhook's batches, its SQL, outcomes and person tasks
src/app/api/stripe/webhook/route.ts   the route (public)
src/payments/actions.ts, PayLinkCard.tsx, links.ts, CustomLinksCard.tsx   link actions and card; labs' customer links (orders skill)
src/payments/StripeCard.tsx     Settings' Stripe card (mode, two switches, unmatched count)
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
- **Close the open session before any change to what a customer would pay** (a line, shipping, tax, paying by hand, cancel, delete, the link actions, and an email or delivery change): `closeFirst`, then the write through `writeClosedOrder` / `sendClosedOrder`, never `writeOrder` alone. The driver (Neon HTTP) holds no lock across a call to Stripe, so the write is compare-and-set: its first statement is `sessionGuard`, which stops the whole batch by a deliberate division by zero (Postgres 22012) if the stored session is no longer the one closed ("This order changed. Try again."). `orders.updated_at` is the marker Pay compares before it keeps a new session.
- **The event row does the same for a repeated event**: `recordEvent` divides by the rows it inserted, so a second delivery fails the batch with 22012, nothing written, answered 200. A real 22012 from any other statement in those batches would read the same; nothing else divides.
- **Two public routes**: `/pay/[token]` (page and checkout) and `/api/stripe/webhook`, each file's first line `// public: <reason>` (`verify-guards`). They are the only unguarded code. Never add a third without the same line and a spec.
- **Test keys only.** A key not starting `sk_test_` or `rk_test_` throws before any call unless `VERCEL_ENV` is `production` (`clientOptions`). `paymentsMode` is `off` (no key), `test`, `live` (`sk_live_`/`rk_live_`) or `invalid` (anything else set, such as a publishable key or a typo: payments are off, the Settings card says so). Production stays on test keys until the owner says.
- **`STRIPE_API_BASE`** points the SDK at the browser run's fake. It is honoured only for `http://127.0.0.1:<port>`, with a test key, and never when `VERCEL_ENV` is `production`. Never set it anywhere that is deployed.
- **Only `src/payments/stripe.ts` imports `stripe`**; `scripts/stripeImports.ts` fails `npm run check` otherwise, and refuses `@stripe/*`. Everything else takes the `Payments` interface, so every unit test stands Stripe in.
- **This API version (`2026-11-18.endive`) takes `allowed_payment_method_types`**, not `payment_method_types`. It only filters what the Stripe Dashboard has switched on: cards and ACH Direct Debit must both be on in the Dashboard, or the bank option never shows whatever the Settings switch says.
- **A session lasts 23 hours** (Stripe's most is 24). A customer coming back later presses Pay again and gets a fresh one.
- **The 303 goes only to `checkout.stripe.com`** (`isCheckoutAddress`). Any other address, or a custom checkout domain at Stripe, makes Pay answer "try again". Wanting a custom domain means changing that check first.
- **A session names its order only when `metadata.order_id` equals `client_reference_id` and the currency is USD** (`orderNamed`). A Dashboard Payment Link can set the reference but not the metadata, so its payment matches no order (counted on the Settings card).
- **The wrong mode is recorded and changes nothing**: a live event outside production (`live_outside_production`), a test event in production (`test_in_production`). If the Dashboard shows an event delivered and nothing happened, look at `stripe_events` first.
- **Refunds are recorded, not acted on, and never go down** (`refunded_cents` takes the charge's total refunded, never lower; an older event is `stale`; a failed refund does not lower it). A refund or dispute that arrives before its payment is recorded finds no order: it is `no_order`, not on the Settings count (that counts payments), and the refund must be entered by looking at the payment in Stripe.
- **Tasks for a person are once per order for ever** (`PERSON_TASKS`: a refund to make, a failed bank payment, a dispute): the insert skips when the project already has a task of that title, done ones included. A second failure of the same order adds nothing.
- **The base address is `NEXTAUTH_URL`** (`src/payments/site.ts`), never the address a page was opened through, so an alias or a preview never reaches a customer. It must be the site's public address, since Stripe sends the customer back to it.
- **The app's rate limits count per server instance** (in memory), which is weak on Vercel: the firewall rule on `/pay/*` is the real limit. The webhook has no limiter on purpose (Stripe's retries must not be refused).
- **Never log a pay token, a session's address, a key, a signing secret, or a customer's name, email or address.** Name an order by its number, an event or session by the last 6 characters of its id. Drizzle's error text carries query parameters (the email among them): catch and log a fixed line or the error's name, never the message.
- Other facts the reviews left: an order can read paid at a total Stripe did not take (`paid_differs`: the money was taken, the Money card says both amounts); line titles an admin types are shown to the customer and to Stripe; Stripe Tax on a pickup order works from the billing address, not the studio's.

## Testing

- **Unit and browser tests never call Stripe.** Units pass a stand-in `Payments`; `npm run e2e` points the server at `scripts/fakeStripe.ts` (port 3102) with an invented test key (`scripts/e2eEnv.ts`) and signs its own events with an invented secret (`tests/e2e/stripeEvents.ts`, by Stripe's documented HMAC scheme). The 303 is read, never followed. Rows are `E2E pay: ` / `E2E webhook: ` / `E2E links: `, removed by the spec with their `stripe_events` rows.
- **`pay.spec.ts`'s last block walks the whole path** (link in the browser, the customer's page, Pay, a signed event, the order, the Schedule, the page) for a card, a bank payment cleared and one failed.
- **Locally against real test Stripe** (a person's steps; needs the sandbox keys of the runbook in `.env.local`, edited by hand, and the Stripe CLI, which is not installed here). Stripe's page: docs.stripe.com/webhooks, "Test locally without a registered URL".
  1. `stripe login`.
  2. `stripe listen --all-snapshot --forward-to 127.0.0.1:3100/api/stripe/webhook` (needs CLI v1.51.0 or later; `--all-snapshot` because the handler reads snapshot events).
  3. It prints `Ready! Your webhook signing secret is 'whsec_…'`. That value is this session's `STRIPE_WEBHOOK_SECRET`: put it in `.env.local` yourself, never the Dashboard endpoint's, and restart the dev server so it is read.
  4. In admin make an order with lines, Get payment link, open it, Pay, and pay at Stripe with `4242 4242 4242 4242` (any future expiry and CVC). Watch the listen terminal for the 200s and the order go paid.
  5. `stripe trigger` makes events for objects that name no order: they are recorded `no_order` and change nothing. Use real Pay presses to test an order.
  6. `NEXTAUTH_URL` must be the dev address (`http://127.0.0.1:3100`) for the return address to come back to you.
  Test numbers (docs.stripe.com/testing): decline `4000 0000 0000 0002`, dispute `4000 0000 0000 0259`. ACH (docs.stripe.com/payments/ach-direct-debit/accept-a-payment): routing `110000000`, account `000123456789` succeeds, `000111111113` fails as closed, `000222222227` insufficient funds, `000000000009` stays processing.
- **On a preview**: `*.vercel.app` does not load from the owner's network, so a preview can receive Stripe's events but not be watched from his machine: look at the Dashboard's Event deliveries and at the order through the copy of the database. If the preview has Vercel deployment protection, Stripe's POST is stopped (it counts 3xx and 4xx as failures) unless the endpoint address carries `?x-vercel-protection-bypass=<secret>` (Vercel's protection-bypass-automation page, "Other webhook services"). Treat that secret like a key: it lives in the Stripe endpoint's address and Vercel, never in the repo. Do not run `vercel link`, `vercel env pull` or `vercel integration add` in this repo: they overwrite `.env.local`.

## Going live: the owner's steps, in order

Each is one action by Dylan. No secret goes in the repo, a chat or a log.

1. Create the Stripe account and give it the studio's business details.
2. Create a general sandbox (not the legacy test mode, which shares settings with live).
3. In the sandbox's payment method settings, switch on cards and ACH Direct Debit.
4. In the sandbox, create a secret key (its name starts `sk_test_`, or `rk_test_` for a restricted key; a restricted key needs only what the app calls: create, expire and read Checkout Sessions).
5. Put it in `STRIPE_SECRET_KEY` in `.env.local` by hand, and on the Vercel Preview environment for the `rebuild` branch.
6. In the sandbox's Webhooks tab, Create an event destination: Your account, payload Snapshot, API version `2026-11-18.endive`, endpoint `<preview address>/api/stripe/webhook` (with the protection bypass query if the preview is protected), and exactly these six events (`src/payments/events.ts`): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`.
7. Reveal that endpoint's signing secret and put it in `STRIPE_WEBHOOK_SECRET` on the same Vercel environment. Redeploy so it is read.
8. Set `NEXTAUTH_URL` on that environment to the address customers will be sent back to.
9. In Settings, read the Stripe card: it should say test mode. Decide the two switches (Stripe Tax, pay by bank). For Stripe Tax add a registration in the sandbox.
10. Make a card payment (an order with lines, Get payment link, Pay, card `4242 4242 4242 4242`). In admin: the order reads paid by Stripe today, its build tasks are on the Schedule and the To build card, the page says paid, and the Dashboard shows the event delivered.
11. Make a bank payment with the test account above. In admin: Payment clearing with the link card saying a bank payment is clearing; then paid.
12. Make a bank payment that fails (the closed account). In admin: unpaid again, a task "A bank payment failed: order #N" in the order's project, Pay works again.
13. Make a payment with the decline card. In admin: nothing changes, the order stays unpaid.
14. Pay an order, then refund it from the Dashboard (full, then try a part on another). In admin: the Money card shows Refunded, the header says Refunded when it is in full, builds stay on the Schedule.
15. Change a line on an order with an open link (without paying), open the link again: the customer sees the new total and the old session is expired in the Dashboard.
16. On the Settings card, check no payment "matched no order" from these tests.
17. Firewall: a rate limit on `/pay/*` in the Vercel dashboard (the swap checklist has the line).
18. Only then, as a separate decision on Dylan's word: in the live Dashboard turn on cards and ACH Direct Debit, make a live key and a live endpoint (the same six events, the same API version, Snapshot), put the live key and its signing secret on the Production environment only, and make one real small payment and refund it. Production's code accepts a live key only because `VERCEL_ENV` is `production`; no other environment ever should hold one.
