# New Admin, Stage 5: Stripe — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An order can be paid without Shopify. An admin gets a payment link for an order; the customer opens it, sees what they are paying for, and pays on Stripe's hosted page; Stripe tells admin, and the order becomes paid with its due day and build tasks, exactly as when it is marked paid by hand. Labs' customer links show up in Orders. Everything runs on Stripe's test keys; the website and labs are not changed and keep using Shopify.

**Architecture:** A new folder `src/payments/` beside `src/orders/`. One file talks to Stripe (`src/payments/stripe.ts`, the only importer of the `stripe` package, behind a small interface so every test stands it in). Everything that decides something (what a session contains, whether an order may have a link, what an event means for an order) is a pure function with unit tests; the writes reuse stage 3's SQL (`payOrder`, `orderWrite` in `src/orders/statements.ts`) so a Stripe payment and a hand payment cannot drift apart. Two routes are public: the customer's page `/pay/[token]` and Stripe's `POST /api/stripe/webhook`. The webhook is the only thing that marks an order paid from Stripe.

**Tech Stack:** As stage 4. New: the `stripe` package, 23.3.0, pinned to API version `2026-11-18.endive` (fact D7). Stripe's API changes: before writing any call, read the page for it on docs.stripe.com and the installed package's types. Do not write a parameter or an event field from memory. The survey cites the page for each fact.

**Spec:** `docs/superpowers/specs/2026-12-06-admin-rebuild-design.md` (the Stripe section, "Labs' customer links, read only", Orders, Data, stage 5 of Stages). Read it, `CLAUDE.md`, and the `architecture`, `orders`, `settings` and `kit` skills before any task. The survey this plan is written from is `.superpowers/sdd/stage-5-facts.md` (git-ignored; facts are cited as A1.4, D2.2 and so on).

## Decisions taken for this stage

The orchestrator settled these from the survey. Each is Dylan's to overrule at the checkpoint; the ones marked **(asked)** were put to him before the build.

- **The customer sees a page of ours before Stripe's** (F1). `/pay/<token>` shows the order number, the lines, shipping, tax and total, and one Pay button. Pressing it makes the Stripe session and sends them on. Mail and chat apps that preview a link therefore make no session. After paying, Stripe sends them back to the same page, which says what the order's state is. The page never marks anything paid: only the webhook does.
- **One link per order** (F2): a nullable `pay_token` on the order, 22 url-safe characters from 16 random bytes, as labs' share tokens are. "New link" replaces it, so the old address stops working. "Turn off link" clears it.
- **A session is built fresh from the order each time Pay is pressed** (F3), and the order remembers its one open session. Anything that makes that session wrong closes it at Stripe first: a changed line, shipping or tax; a new link or the link turned off; marking paid by hand; cancelling; deleting. If Stripe says the session is already complete, the change is refused: "This order is being paid right now. Try again in a minute." If Stripe cannot be reached, the change is refused too. So a payment for an order that has since changed, been cancelled or been deleted can only happen in the seconds between the customer paying and our asking.
- **If money still arrives where it should not** (F6: the order was meanwhile paid by hand, cancelled or deleted), nothing is refunded automatically. What Stripe took is recorded on the order, the Money card says so with a link to Stripe, and a task "Refund a Stripe payment: order #N" is added to the order's project. A payment that matches no order is recorded and counted on the Settings card.
- **Who may get a link** (F4): any order that is unpaid, not cancelled, has at least one line and a total of at least $0.50. No email is needed; Stripe asks for one.
- **Pay by bank means ACH Direct Debit** (F7, F14; D4): the customer signs in to their bank on Stripe's page; 0.8% capped at $5; it needs no Stripe customer record. The spec's "bank transfer" price is this method's price. Stripe's other bank method (the customer wires money to an account number) is not offered: it needs a customer record per payer and has part-payments.
- **A bank payment takes about four business days**, so an order gains a "Payment clearing" state between Unpaid and paid: shown on the order and the list, not counted as revenue, no due day, no build tasks. It becomes paid when Stripe says the money arrived, on that day. If it fails, the order is Unpaid again, the link works again, and a task says so.
- **A refund is recorded, not acted on** (spec: "A refund marks the order refunded"). The refunded amount shows on the Money card; an order refunded in full shows "Refunded" and leaves Numbers; it is not cancelled automatically, because whether to stop the build is a person's call. A bank payment disputed after it cleared adds a task.
- **Stripe Tax is a switch that starts off** (F8). The spec said on. It starts off because it collects nothing until Squarage's tax registrations are entered in Stripe, and a session asking for it before Stripe Tax is set up may be refused (unconfirmed). Off: the tax typed on the order is charged as a line. On: Stripe works the tax out from the customer's address, and that amount replaces the typed one when the order is paid.
- **Shipping is the amount typed on the order** (F9), sent as one fixed rate named for the delivery ("Shipping", "Local delivery", "Pickup"). Stripe collects a US address unless the order is a pickup.
- **Stripe's address and email fill the order only where it has none** (F10). What was typed is never overwritten.
- **The paid day is the day the money is confirmed**, in the studio's time zone as the rest of Orders reckons days. Paid via reads "Stripe". Card or bank is not stored: Stripe shows it.
- **Labs' customer links are a list with a button, not automatic** (F11). The spec said admin creates the order when a link is paid. The list is read from `shared_designs`; a paid link with no order shows "Add to orders". It is a button because the links paid before today may already be in the old sales tracker (one paid invoice on the copy would become an order at once, B1.3), and because labs' "paid" can be undone later (B2.4). Cost: one click per paid link.
- **An order made from a link**: source `custom_link`, paid on labs' paid day, paid via `shopify` when labs recorded a Shopify order and `other` when it was marked by hand, one line for a shelf ("Custom shelf", "Custom corner shelf", "Custom console", with the finish) at the link's price, or the invoice's own lines marked from stock (materials are bought, not built). Shipping as on the row, 0 when labs left it to Shopify.
- **Without keys the app says so and nothing breaks**: with no `STRIPE_SECRET_KEY`, the order's link control reads "Payments are not connected yet." and `/pay` pages say the same in customer words. A live key outside production is refused at start-up of the first call. This is how the stage is built before Dylan's test keys exist.
- **Snapshot events at the pinned API version** (F15), and the handler reads only the fields it checks with zod.
- **The real proof needs Dylan** (F12, F16): a Stripe sandbox and its test keys, and either the Stripe CLI on his machine or a test webhook pointed at the preview. Until then every test stands Stripe in and signs its own events. The steps are Task 9's.

## Global Constraints

All of stage 4's constraints stand (branch, folders, no `drizzle-kit`, the copy only, dry-run scripts, no customer data in logs, the kit rule, guards on every action and handler, `ActionResult`, the Neon HTTP driver's batches, cents, e2e rows prefixed and removed, copy style, the dev server, the verify order, commits). In addition:

- **Card data never touches admin.** No card field, no Stripe.js, no publishable key. Payment happens on Stripe's hosted page.
- **Only `src/payments/stripe.ts` imports `stripe`**, enforced by a test like the Blob one (`scripts/blobImports.ts` is the model). Every other module takes the interface it exports. Tests never call Stripe: they pass a stand-in.
- **Test keys only.** `STRIPE_SECRET_KEY` must start `sk_test_` or `rk_test_` unless `VERCEL_ENV` is `production`; anything else throws before any call. Live keys are a separate step with Dylan, not in this stage. Never print, log or commit a key, a signing secret, a session's address, a pay token, or a customer's name, email or address. An order is named by its number, a session or event by its id's last 6 characters.
- **The two public routes are the only new unguarded code.** Each file's first line is `// public: <reason>`; both prefixes go in `PUBLIC_PREFIXES` with tests (A5.4). They answer the same words for a token that never existed, was replaced, or is malformed. They are rate-limited per address with the existing limiter (`src/email-capture/rateLimit.ts`, moved to `src/lib` if shared).
- **The webhook trusts nothing before the signature.** It reads the raw body with a size cap (64 KB), verifies it with `STRIPE_WEBHOOK_SECRET` through the SDK, and only then parses. A bad signature is 400 and writes nothing. It answers 2xx for every verified event, including ones it ignores, and 5xx only when a write failed, so Stripe retries.
- **Every write the webhook makes is safe to receive twice and in any order** (A7.4, D2.5). The event's id is recorded in the same batch as its effect. Paying is idempotent by the order's own state, as `payOrder` already is.
- **Paying from Stripe and paying by hand share one statement.** The webhook goes through `orderWrite` with `payOrder`; nothing copies that SQL.
- Migration `0004`: one new table and new nullable columns on `orders` only. No check constraint is changed (A7.3). `shared_designs` and every labs table are read, never written.
- The stage's skill is `.claude/skills/payments/SKILL.md`, one line in `CLAUDE.md`'s Skills list; the `orders`, `settings` and `architecture` skills and `docs/swap-checklist.md` are updated by the task that changes what they describe.

## Review Focus

Each line is pinned by a test in the task named.

1. Stripe delivers the same event twice, or `completed` and `async_payment_succeeded` both say paid: the order is paid once, with one set of build tasks (Task 5).
2. Someone posts a forged or stale event to the webhook: nothing is written (Task 5).
3. The order's total changes after the customer opened Stripe's page: they cannot pay the old amount; and if they already have, the order says what was taken (Tasks 3 and 5).
4. A link that was replaced, an order that was cancelled or paid, and an address that never existed all show a customer the same calm page, and never another customer's order (Task 4).
5. A bank payment that fails after "completed" leaves the order Unpaid with a working link, not paid and not stuck in "clearing" (Task 5).

## File Structure

- `migrations/0004_payments.sql`, `src/db/schema.ts` — the columns and the table.
- `src/payments/payment.ts` — types and constants. `rules.ts` — pure rules. `session.ts` — pure: order to session request. `events.ts` — pure: event to effect. `stripe.ts` — the SDK. `statements.ts` — SQL. `queries.ts`, `actions.ts` — reads and guarded writes. `webhook.ts` — the handler's logic. `links.ts`, `linkQueries.ts` — labs' customer links.
- `src/payments/PayLinkCard.tsx`, `StripeCard.tsx`, `CustomLinksCard.tsx`, `PayPage.tsx` — components.
- `src/app/pay/[token]/page.tsx`, `src/app/pay/[token]/checkout/route.ts`, `src/app/api/stripe/webhook/route.ts`.
- Changed: `src/orders/` (statuses, Money card, list, Numbers, the actions that must close a session), `src/settings/` (two switches), `src/auth/paths.ts`, `scripts/` (the import ban).

---

### Task 1: The data and the rules

**Files:** Create `migrations/0004_payments.sql`, `src/payments/payment.ts`, `src/payments/rules.ts` (+ tests). Modify `src/db/schema.ts`, `src/db/schema.test.ts`, `src/orders/order.ts`, `src/orders/rules.ts`, `src/orders/money.ts`, `src/orders/numbers.ts`, `src/orders/queries.ts`, `src/settings/values.ts`, `src/settings/queries.ts` (+ their tests).

**Interfaces — produces:**
- `orders` gains, all nullable: `pay_token varchar(64)` unique; `stripe_session_id text`; `stripe_payment_intent_id text` unique; `stripe_paid_cents integer`; `stripe_paid_at timestamptz`; `payment_pending_at timestamptz`; `refunded_cents integer`; `share_token varchar(64)` unique.
- Table `stripe_events`: `id varchar(255)` primary key (Stripe's event id), `type text` not null, `object_id text` not null, `order_id varchar(255)` null (no foreign key: an order may be deleted), `outcome varchar(40)` not null, `created_at timestamptz` not null default now.
- `OUTCOMES = ['paid','pending','failed','refunded','disputed','already_paid','cancelled','no_order','ignored'] as const`.
- `OrderStatus` gains `'clearing'` and `'refunded'`: `orderStatus` answers `cancelled` first; `refunded` when paid and `refunded_cents >= stripe_paid_cents > 0`; `clearing` when unpaid and `payment_pending_at` is set; the rest as now.
- `linkProblem(order): string | null` — null when a link may exist: unpaid, not cancelled, at least one line, total at least `MIN_CHARGE_CENTS = 50` and at most `MAX_ORDER_CENTS`. also refused while a bank payment is clearing. Messages: `This order is paid.` / `This order is cancelled.` / `Add an item first.` / `The total is under 50 cents.` / `A bank payment is clearing.`
- `strayPayment(order): { cents: number } | null` — what Stripe took on an order whose payment is not Stripe's: `stripe_paid_cents` set while `paid_via` is not `stripe` or the order is cancelled.
- `revenueCents(order)` in `money.ts`: the total less `refunded_cents`, never below 0. Numbers uses it and leaves out `clearing` orders.
- Settings keys `stripe_tax` and `pay_by_bank` with readers `stripeTaxOn(value): boolean` (unset is false) and `payByBankOn(value): boolean` (unset is true), and `getStripeSettings(): Promise<{ tax: boolean; bank: boolean }>`.
- `newPayToken(): string` — 16 random bytes, base64url, 22 characters; `PAY_TOKEN = /^[A-Za-z0-9_-]{22}$/`.

- [ ] Write the migration and the schema declarations with the same constraint names; add the table to `schema.test.ts`. Dry run, apply to the copy, apply with `--e2e`, run `verify-schema`.
- [ ] Tests first for every function above, with the edge of each rule: an order of exactly 50 cents and of 49; `refunded_cents` equal to, under and over `stripe_paid_cents`; `clearing` on an order that is also cancelled (cancelled wins); a setting holding junk reads as its default.
- [ ] Numbers: a refunded-in-full order adds nothing; a part refund subtracts; a clearing order adds nothing. Existing Numbers tests still pass unchanged.
- [ ] `npm run check`; commit.

### Task 2: The Stripe file and the Settings card

**Files:** Create `src/payments/stripe.ts`, `src/payments/session.ts`, `src/payments/StripeCard.tsx`, `scripts/stripeImports.ts` (+ tests). Modify `package.json`, `src/settings/actions.ts`, `src/app/(office)/settings/page.tsx`, the settings skill.

**Interfaces — consumes** Task 1. **Produces:**
- `interface Payments { createSession(request: SessionRequest): Promise<{ id: string; url: string }>; expireSession(id: string): Promise<'expired' | 'complete' | 'gone'>; readEvent(rawBody: string, signature: string): StripeEvent }` and `payments(): Payments | null` (null when `STRIPE_SECRET_KEY` is unset). `paymentsMode(): 'off' | 'test' | 'live'` from the key's prefix. `readEvent` throws `BadSignature` on any verification failure.
- `sessionRequest(order, settings, baseUrl): SessionRequest` in `session.ts`, pure. `mode: 'payment'`; one line item per order line with `price_data` (`currency: 'usd'`, `unit_amount`, `product_data.name` = the line's title cut to Stripe's limit) and its quantity; `shipping_options` with one fixed-amount rate named by delivery; `shipping_address_collection` `['US']` unless pickup; `customer_email` when the order has one; `payment_method_types` `['card']` plus `'us_bank_account'` when the bank switch is on; tax off: a last line `Sales tax` when `tax_cents > 0`; tax on: `automatic_tax.enabled` and no tax line; `client_reference_id` and `metadata.order_id` the order's id, the same in `payment_intent_data.metadata`; `success_url` and `cancel_url` back to `/pay/<token>`; `expires_at` 24 hours.
- Actions `saveStripeTax({ on })`, `savePayByBank({ on })`, section `settings`.
- `StripeCard`: one line of state (`Not connected` / `Test mode` / `Live`), the two switches, and the count of payments that matched no order (0 hides the line).

- [ ] Read docs.stripe.com/api/checkout/sessions/create and the installed types; confirm each field name above and correct the plan's names in your report where the docs differ. Install `stripe@23.3.0` exactly.
- [ ] Tests first for `sessionRequest`: the session's amounts add up to `totalsOf(order).total` with tax off; no tax line with tax on; pickup collects no shipping address; a 600-character title; a $0 shipping order; bank switch on and off.
- [ ] `stripe.ts`: the client is made once with `apiVersion` pinned; the key guard (test prefix outside production) throws before any call, tested; `expireSession` maps Stripe's answers to the three values (read the expire page for what a complete session answers).
- [ ] The import ban, tested by a file that imports `stripe` in a temporary fixture.
- [ ] The Settings card and its two actions, with component and action tests. `npm run check`; commit.

### Task 3: The payment link on an order

**Files:** Create `src/payments/statements.ts`, `src/payments/queries.ts`, `src/payments/actions.ts`, `src/payments/PayLinkCard.tsx` (+ tests). Modify `src/orders/actions.ts`, `src/orders/statements.ts`, `src/orders/MoneyCard.tsx`, `src/app/(office)/orders/[id]/page.tsx`, the orders skill.

**Interfaces — consumes** Tasks 1, 2. **Produces:**
- Actions (section `orders`): `createPayLink({ id })`, `replacePayLink({ id })`, `removePayLink({ id })`. Each answers the link's path or a refusal from `linkProblem`.
- `closeOpenSession(orderId, payments): Promise<'none' | 'closed' | 'paying' | 'unreachable'>` — expires the order's stored session if it has one and clears `stripe_session_id` in the same write that the caller makes. Used by: the three link actions, `markOrderPaid`, `cancelOrder`, `deleteOrder`, and every writer of lines, shipping or tax. `paying` refuses with `This order is being paid right now. Try again in a minute.`; `unreachable` with `Stripe could not be reached. Try again.` With payments off there is never a session, so it answers `none`.
- `PayLinkCard` on the order page: with no key, `Payments are not connected yet.`; else `Get payment link`, or the link with Copy, `New link` and `Turn off link` (each confirmed). While clearing: `A bank payment is clearing. Started <day>.` A stray payment: `Stripe took <amount> on <day>. Refund it in Stripe.`

- [ ] Tests first for the actions with `Payments` stood in: a link on a paid, cancelled, empty and 49-cent order is refused; replace gives a different token and the old one finds nothing; each caller of `closeOpenSession` refuses on `paying` and `unreachable` and writes nothing; with no session nothing is asked of Stripe.
- [ ] A real-database test (tests' copy): two `createPayLink` calls at once leave one token.
- [ ] The card and the Money card's lines, component tests. `npm run check`, `npm run e2e`; commit.

### Task 4: The customer's page

**Files:** Create `src/app/pay/[token]/page.tsx`, `src/app/pay/[token]/checkout/route.ts`, `src/payments/PayPage.tsx` (+ tests), `tests/e2e/pay.spec.ts`. Modify `src/auth/paths.ts` (+ test), `src/payments/queries.ts`, `src/payments/statements.ts`.

**Interfaces — consumes** Tasks 1 to 3. **Produces:**
- `getPayView(token): Promise<PayView>` where `PayView` is `{ state: 'open', number, lines, shippingCents, taxCents | null, totalCents } | { state: 'clearing' | 'paid' | 'refunded', number } | { state: 'closed' }`. A malformed, unknown or replaced token, a cancelled order and payments being off are all `closed`. It returns no customer name, email or address.
- The page: studio name, `Order #N`, the lines, shipping, tax (or `Tax is worked out at checkout.` with Stripe Tax on), the total, one Pay button (a plain form posting to the checkout route). `paid`: `This order is paid. Thank you.` `clearing`: `Your bank payment is on its way. It can take a few business days.` `closed`: `This link is not active. Write to us and we will send a new one.` Just back from Stripe and not yet paid: `Thank you. We are confirming your payment.`
- `POST /pay/[token]/checkout`: rate-limited; reads the order under its lock, closes any open session, makes a new one, stores its id, answers 303 to Stripe's address. Anything wrong answers 303 back to the page.

- [ ] Tests first: `getPayView` for every state; the page shows no customer detail (assert the rendered text holds none of the order's name, email, address); two tokens never show each other's order; the route stores the session id and redirects only to an address on `checkout.stripe.com`; a session whose creation fails leaves the order unchanged; the limiter.
- [ ] `PUBLIC_PREFIXES` gains `/pay` and `/api/stripe/webhook`, with the path tests' traversal cases; `verify-guards` accepts the two `// public:` files and still fails a third unguarded one.
- [ ] `tests/e2e/pay.spec.ts`, signed out, with Stripe stood in by the e2e server's environment: open page, pay, closed page, a replaced link. Rows prefixed `E2E pay: `. All three checks; commit.

### Task 5: The webhook

**Files:** Create `src/payments/events.ts`, `src/payments/webhook.ts`, `src/app/api/stripe/webhook/route.ts` (+ tests), `tests/e2e/webhook.spec.ts`. Modify `src/payments/statements.ts`, `src/orders/statements.ts` (only to export what is reused).

**Interfaces — consumes** Tasks 1 to 4. **Produces:**
- `effectOf(event): Effect` in `events.ts`, pure: `checkout.session.completed` with `payment_status` `paid` → `pay`; with `unpaid` → `pending`; `checkout.session.async_payment_succeeded` → `pay`; `checkout.session.async_payment_failed` → `fail`; `checkout.session.expired` → `expired`; `charge.refunded` → `refund` with the charge's `amount_refunded`; `charge.dispute.created` → `dispute`; anything else → `ignore`. Each carries the ids it needs (session, payment intent, order id from `client_reference_id`) and, for `pay`, `amount_total`, the tax amount, the customer's email and shipping address as one text.
- `fulfilPaidSession(paid: PaidSession, eventId): Promise<Outcome>` — the spec's "paid session becomes an order" as one function. One batch: record the event (`on conflict do nothing`), lock the order, set the Stripe columns, fill the email and address only where empty, set `tax_cents` when Stripe Tax worked it out, clear `payment_pending_at` and `stripe_session_id`, then `payOrder` and the reconcile through `orderWrite`. An order already paid by hand or cancelled keeps its state, records what Stripe took, and gets one task `Refund a Stripe payment: order #N` (never a second). No order: outcome `no_order`.
- The other effects, each one batch with its event row: `pending` sets `payment_pending_at` and `stripe_payment_intent_id` and clears `stripe_session_id` (the session is complete, so nothing is open); `fail` clears `payment_pending_at` and adds its task; `expired` clears `stripe_session_id` only if it is that session; `refund` sets `refunded_cents` to the charge's total refunded (found by `stripe_payment_intent_id`; never lowered by an older event); `dispute` adds its task.
- `handleWebhook(rawBody, signature, payments): Promise<{ status: 200 | 400 | 500 }>`.
- Tasks added for a person, in the order's project, owner the build owner, due today, each at most once per order: `Refund a Stripe payment: order #N`; `A bank payment failed: order #N`; `Stripe dispute: order #N`.

- [ ] Read docs.stripe.com/webhooks, the fulfilment guide and the event object pages for the fields above; correct names in your report. Build test events with the SDK's own test-signature helper and a secret the test owns.
- [ ] Tests first, pure: every row of `effectOf`; an event missing a field the handler needs is `ignore`, not a throw.
- [ ] Tests first, real database (tests' copy), through `handleWebhook`: Review Focus 1, 2, 3 and 5 as written; `async_payment_succeeded` arriving before `completed`; a refund for an unknown payment intent; a part refund then a full one; a payment for a cancelled order, for an order paid by hand, for a deleted order; a body over the cap; a signature older than the SDK's tolerance. Each asserts the order's row, the build tasks' count and the `stripe_events` row.
- [ ] The route: raw body by `request.text()` with the cap applied to the bytes read; no session; the `// public:` line. `tests/e2e/webhook.spec.ts` posts signed events to the running build. All three checks; commit.

### Task 6: Orders shows the new states

**Files:** Modify `src/orders/OrderList.tsx`, `OrdersHeader.tsx`, `MoneyCard.tsx`, `NumbersView.tsx`, `src/orders/queries.ts`, Home's money cards where they count unpaid or revenue, `tests/e2e/orders.spec.ts`, `numbers.spec.ts`, the orders skill.

- [ ] `Payment clearing` orders sit in the Unpaid group with a badge; `Refunded` orders in their paid group with a badge; the Money card shows `Paid <day> by Stripe`, `Refunded <amount>`, and the stray-payment line from Task 3. Mark paid by hand is offered on a clearing order only after the confirm `A bank payment is clearing. Mark it paid anyway?` (there is no open session to close: `pending` cleared it; the later success then lands as a stray payment and is flagged). When `stripe_paid_cents` differs from the order's total (a line was changed while a bank payment was clearing), the Money card says `Stripe took <amount>. The order's total is <amount>.`
- [ ] Home and Numbers use `revenueCents` and leave clearing orders out. Tests first for each; e2e for the badges with rows written directly. All three checks; commit.

### Task 7: Labs' customer links

**Files:** Create `src/payments/links.ts`, `src/payments/linkQueries.ts`, `src/payments/CustomLinksCard.tsx` (+ tests). Modify `src/payments/actions.ts`, `src/app/(office)/orders/page.tsx`, `tests/e2e/orders.spec.ts`, the orders skill.

**Interfaces — produces:**
- `listCustomLinks(): Promise<CustomLink[]>` — `shared_designs` grouped by `token`, newest first: the customer's name, each option (number, variant, finish, price, state), the link's state (`paid` if any row is, else `open` if any is, else `revoked`), and the order number if an order carries the token. Never selects `svg_preview`, `design` or `render` for the list.
- `orderFromLink(rows): NewOrder | { problem: string }` in `links.ts`, pure, as the Decisions say. Read labs' `src/lib/shares/types.ts` for the invoice's shape; an invoice whose lines cannot be read is a problem, not a guess.
- Action `addLinkToOrders({ token })`, section `orders`: one batch that makes the project, the order (`source` `custom_link`, `share_token`), its lines, pays it and reconciles; refused when the link is not paid or an order already carries the token (the unique column decides a race).
- `CustomLinksCard` on the Orders page: one row per link with its state, `Add to orders` on a paid link with no order, the order's number as a link otherwise, and `Open labs` to labs' orders page.

- [ ] Tests first: grouping; a link with a paid and a revoked row; `orderFromLink` for a shelf, a corner, a console and an invoice; a row with null shipping; two `addLinkToOrders` at once make one order (real database). The one invented `shared_designs` row a spec needs is inserted and removed by that spec on the tests' copy only, id `shr_e2e…`.
- [ ] All three checks; commit.

### Task 8: The skill, the checklist, the whole flow

**Files:** Create `.claude/skills/payments/SKILL.md`. Modify `CLAUDE.md`, `.claude/skills/architecture/SKILL.md`, `docs/swap-checklist.md`, `tests/e2e/pay.spec.ts`.

- [ ] The skill: the flow in ten lines, the states, the traps (only the webhook pays; close the session before changing an order; the two public routes; test keys only), how to test locally with the Stripe CLI and on a preview (the address needs Vercel's protection bypass if the preview is protected, E4), and the runbook for going live as a list of steps that are Dylan's.
- [ ] The swap checklist gains: `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` per environment, registering the webhook's address with the events Task 5 handles, a firewall rate limit on the two public paths, and that production stays on test keys until Dylan says.
- [ ] One e2e walk through the whole path with Stripe stood in: link, page, pay, signed `completed` event, the order paid with its build task; then the same with a bank payment through clearing to paid, and through clearing to failed. All three checks; commit.

### Task 9 (orchestrator): review, the real sandbox, the checkpoint

- [ ] Final whole-branch review, one fix wave, one re-check.
- [ ] With Dylan's sandbox keys in `.env.local` (put there by hand, never by a pull): one real session paid with card `4242 4242 4242 4242`; one with the test bank account; one declined; a refund made in Stripe's dashboard; each arriving through `stripe listen` or the preview's endpoint. Compare every field name the handler reads against a real event.
- [ ] Push; show Dylan: get a link, open it signed out, pay, watch the order change.
