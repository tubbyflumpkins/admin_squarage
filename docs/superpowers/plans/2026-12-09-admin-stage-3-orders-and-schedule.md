# New Admin, Stage 3: Orders and Schedule — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the office its orders: an order typed in by hand, marked paid, due a lead time later, with a build task for each thing to make; the Schedule and Numbers tabs; two Home cards; and the old tracker's 22 sales carried over. It ends ready for the swap, which happens only on Dylan's word.

**Architecture:** As stage 2. Tables in `src/db/schema.ts`, reads in `src/orders/queries.ts`, writes as server actions in `src/orders/actions.ts`, pages under `src/app/(office)/orders/`. Every rule that decides something (totals, due days, which build tasks should exist, how an item's state and its task follow each other) is a pure function in `src/orders/` with unit tests; the actions read, ask the rule, and write the answer in one statement or one `sql.transaction([...])`. Every order owns one row in `projects`, so the order page reuses the project page's parts.

**Tech Stack:** As stage 2 (Next.js 15.5 on webpack, React 19, TypeScript strict, Tailwind v4, drizzle-orm 0.45 on Neon's HTTP driver, next-auth v4, zod 4, vitest, Playwright). New in this stage: `eslint` and `eslint-config-next` (Task 1 only). No chart library: the one chart is a kit part.

**Spec:** `docs/superpowers/specs/2026-12-06-admin-rebuild-design.md` (stage 3 of its Stages section; the Orders, Home, Roles and Data sections). Read it, `CLAUDE.md`, and the `kit`, `architecture`, `tasks` and `projects` skills before any task. `docs/swap-checklist.md` is the list the swap is run from: a task that learns something the swap needs adds a line there.

## Decisions taken for this stage

Dylan answered the stage 2 checkpoint with "keep going". The orchestrator settled what follows; each is Dylan's to overrule at the checkpoint.

- **Every order has a project from the moment it is typed**, not from the moment it is paid (the spec says paid). The order page then always has its to-dos, links and notes, and "send the invoice" can be a to-do on an unpaid order. Build tasks still appear only when the order is paid.
- **An order's project is the order's, not a project.** It never shows on Projects or in a project picker. Its name is always `Order <number> · <customer name>`. It cannot be renamed, marked done or deleted from the project side.
- **What a creator sees of an order:** a build task's title, and its label `Order <number> · <customer name>` as plain text, in Everyone's to-do list. Never the order page, the money, the email or the address, and never the order's notes or links.
- **An order line has a quantity** (default 1). One line is one build task (`Build 4 × Mateo chair`).
- **An order keeps where it came from** (the old tracker's channel: Flea, Personal, Outreach, Ads), as an optional field. Numbers shows revenue by month, by collection and by where it came from. The old Analysis tab had the first and the last; "by collection" is the spec's.
- **A free-text line carries its collection as a name** picked from a list, until stage 4's products supply it.
- **Revenue** is the lines of paid, uncancelled orders (shipping and tax left out), counted in the month it was paid. This agrees with the old tab for every carried sale.
- **Mark paid can be undone** while nothing has been started. After that the way out is Cancel. A cancelled order stays in the list; only an order that is not paid can be deleted.
- **Build tasks go to one person**, picked in Settings ("Build tasks go to"). Nobody is picked until someone picks.
- **A password change or reset ends that person's sessions** in admin, their own current one included: they sign in again with the new password. Labs' sessions are not affected (no labs changes).
- **Old sales:** one order per sale, except that the same customer's sales typed on the same day with the same status, delivery and channel become one order with several lines. Fulfilled becomes paid and delivered; dead becomes cancelled and unpaid; in progress and not started become paid on their placement day and open.
- **The browser tests move to their own database copy** (Neon branch `rebuild-e2e`, already created). The copy Dylan looks at is no longer written by tests.
- Tasks run one after another. The task that needs a new kit part adds it to `src/kit` with a demo and a test.

## Global Constraints

- Work only in `~/code/admin_rebuild` (branch `rebuild`). `~/code/admin_squarage` (the live admin, `main`), `~/code/labs` and `~/code/squarage` are read-only: read or copy files out of them, never write, never run their scripts.
- Never run `drizzle-kit` in any form. Database changes are additive SQL files in `migrations/`, applied by `scripts/migrate.ts`, with plain `create table` (never `if not exists`). Never alter or drop an old table, a labs table, or `users`. The old tracker's tables (`sales`, `sale_subtasks`, `products`, `collections`, `sale_channels`) are read, never written.
- `.env.local` holds two connections: `DATABASE_URL` (the copy Dylan looks at) and `E2E_DATABASE_URL` (the tests' copy). Never edit it, print it, or run `vercel link` / `vercel env pull`. Never print a connection string or `NEXTAUTH_SECRET`; a database is named only by its host's first label. Production is never touched in this stage by any task but the orchestrator's last one.
- Every script that writes is a dry run unless `--apply --host <label>` is given, and its first line names the database's label and whether it writes. On the copy, a task applies only what its own steps say.
- Never print, log or commit a customer's name, email or address, or an email address or password hash from `users`. Scripts name a sale or an order by its id, number, item, day and amount.
- The kit rule holds: outside `src/kit`, `src/shell/Navigation.tsx` and `src/shell/AccountMenu.tsx`, only layout classes and kit parts. A missing part goes into `src/kit` with a demo on `/kit` and a test. The exempt list is not widened.
- Every server action and API route starts with `await requireSectionForAction('<section>')`, written out in that function. Pages start with `await requireSection('<section>')`. Everything under `/orders` and every order action is `orders` (admin only). Tasks stay `home`, projects `projects`.
- Every action takes `unknown`, validates with zod, and returns `ActionResult`. It never throws to the client and never returns a raw error message. Failures go through `failureOf`.
- The Neon HTTP driver has no interactive transactions. A write that must be all-or-nothing is one statement or one `sql.transaction([...])`; a write that depends on a check carries the check in its own `WHERE`.
- Days are `'YYYY-MM-DD'` strings in the studio's zone (`src/kit/days.ts`); money is integer cents, shown through `formatMoney`; no `Date` math outside `src/kit/days.ts` and the carry-over mappers. New row ids are `crypto.randomUUID()`.
- Tests never call an outside service. Playwright writes only to the tests' copy: every row a spec creates starts `E2E <tool>: ` (an order's customer name starts `E2E orders: `) and is deleted by that spec, pass or fail.
- Copy a person reads: short sentences, plain words, no em dashes. One `primary` Button per view. Desktop only. Soft, not boxy: nothing a page draws itself.
- Dev server: `http://127.0.0.1:3100`, never `localhost`. Do not stop or restart it; the orchestrator does.
- Verify in this order: `npm run check`, then `npm run e2e`, then `npm run build:check`. Never plain `npm run build`. A red browser test on a loaded machine is re-run once on a quiet one before it is believed; a test is never weakened to pass.
- Commit after each step group with only that task's files. End commit messages with `Co-Authored-By: Claude <model name> <noreply@anthropic.com>`. Do not push.
- Each tool task writes or updates its skill under `.claude/skills/<tool>/SKILL.md` and keeps one line for it in `CLAUDE.md`'s Skills list. `CLAUDE.md` stays under 6,000 characters. No secrets, connection strings, database ids, hosts or email addresses in docs, code or comments.

## Review Focus

Each line is pinned by a test in the task named.

1. An order marked paid twice (a double click, two tabs) gets one build task per line to make, not two (Task 6).
2. Paid on Jan 31 with a 30 day lead time is due Mar 2, and Mar 1 in a leap year; an edited due day moves the open build tasks and leaves finished ones alone (Tasks 5 and 6).
3. An item and its build task never disagree: completing the task makes the item Ready, setting the item back to Building reopens the task, whichever side is clicked (Task 7).
4. A creator who calls an order action directly, or a project action on an order's project, is refused; `/projects/<an order's project id>` shows a creator nothing (Task 5).
5. The carried sales give the old tab's months exactly (2025: Jan $1,335, Jun $1,100, Jul $1,160; Dec 2026 $2,050; $9,270 in all), the dead sale counts nowhere, and a sale stored at 00:00 UTC keeps the day that was typed (Tasks 8 and 9).

## File Structure

```
docs/swap-checklist.md                    what the swap needs (kept current)
eslint.config.mjs                         the linter (Task 1)
migrations/0002_orders.sql                session_cutoffs, orders, order_items
scripts/carry-over-sales.ts               the old sales (dry run unless --apply)
src/lib/useAction.ts, revalidate.ts       one client hook for calling an action; one revalidate call
src/kit/  ConfirmButton Facts BarChart    new parts
src/auth/cutoff.ts                        is this session older than the user's cutoff
src/orders/  order.ts money.ts rules.ts buildTasks.ts queries.ts actions.ts numbers.ts
             OrderList.tsx NewOrderButton.tsx CustomerCard.tsx ItemsCard.tsx ItemDialog.tsx
             MoneyCard.tsx PaidDialog.tsx OrderActions.tsx ScheduleList.tsx NumbersView.tsx
src/home/    ToBuildCard.tsx SalesMonthCard.tsx
src/carryover/sales.ts                    old sales to orders (pure)
src/app/(office)/orders/{page.tsx,schedule/page.tsx,numbers/page.tsx,[id]/page.tsx}
tests/e2e/   orders.spec.ts schedule.spec.ts numbers.spec.ts
```

## Task order

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 (orchestrator).

---

### Task 1: Tests on their own database, a migration checksum, a linter

**Files:**
- Modify: `playwright.config.ts`, `scripts/e2e-server.ts`, `scripts/e2eDatabase.ts` (+ test), `tests/e2e/users.ts`, `tests/e2e/database.ts`, `scripts/migrate.ts`, `scripts/migrations.ts` (+ test), `src/db/schema.ts` (`adminMigrations` only), `package.json`, `.claude/skills/architecture/SKILL.md`
- Create: `eslint.config.mjs`

**Interfaces:**
- Produces: `e2eDatabaseUrl(env: { E2E_DATABASE_URL?: string; E2E_ALLOWED_DB_HOST?: string; DATABASE_URL?: string }): string` in `scripts/e2eDatabase.ts`; `npm run migrate -- --e2e`; `npm run lint`; `checksumOf(sql: string): string` and `changedMigrations(files: { name: string; checksum: string }[], applied: { name: string; checksum: string | null }[]): string[]` in `scripts/migrations.ts`.

- [ ] **Step 1: The tests' database.** `e2eDatabaseUrl` returns `E2E_DATABASE_URL` and throws a `RunnerError` unless all hold: it is set; its host's first label equals `E2E_ALLOWED_DB_HOST` exactly; that label differs from `DATABASE_URL`'s label (the copy). Unit tests: each refusal by its message; a prefix of the allowed label is refused; equal labels for the two connections are refused with `The tests' database is the copy. Refusing.`
- [ ] **Step 2: Use it everywhere a test touches data.** `playwright.config.ts` and `scripts/e2e-server.ts` give the built server `DATABASE_URL = e2eDatabaseUrl(...)` and nothing reads the copy during a run; `tests/e2e/users.ts` and `tests/e2e/database.ts` use the same value. The run's first line is `E2E database: <label>`.
- [ ] **Step 3: `migrate --e2e`** reads `E2E_DATABASE_URL` in place of `DATABASE_URL`; everything else about the runner is unchanged (`--apply --host <label>` still required to write). The browser tests' global setup refuses to start while that database has pending migrations and prints the command that applies them.
- [ ] **Step 4: Checksums.** The runner adds `checksum text` to `admin_migrations` itself if the column is missing (its own table; declare it in `src/db/schema.ts`), stores the sha256 of each file it applies, fills a missing checksum for an already applied file on the next run and says so, and refuses any run while an applied file's checksum differs from the file on disk, naming the file. Unit tests for `changedMigrations`: unchanged is `[]`; one edited file is named; a null stored checksum is not a change.
- [ ] **Step 5: Run it.** `npm run migrate` (the copy) and `npm run migrate -- --e2e`, each dry: both report nothing pending and backfill nothing until applied; then apply each with its own `--host` so the checksums are stored. Paste the four first lines in the report (labels only).
- [ ] **Step 6: ESLint.** Flat config with `eslint-config-next` (core web vitals and TypeScript), ignoring `.next*`, `node_modules`, `test-results`, `playwright-report`. `npm run lint` is `eslint .`; `npm run check` runs it after the typecheck. Fix every error in code. A rule is switched off only by name in the config with a one-line reason; no file-wide or line disables except where a line's reason is written beside it.
- [ ] **Step 7: Verify and commit.** `npm run check` exit 0; `npm run e2e` all passing against the tests' database; a count of `E2E`-prefixed rows on the copy before and after the run is unchanged at 0 (state how it was counted). Update the architecture skill (the two databases, `--e2e`, the checksum, the linter). Commit.

---

### Task 2: One way to call an action from a component

Stage 2's final review parked these. They come first because every order component calls actions.

**Files:**
- Create: `src/lib/useAction.ts` (+ test), `src/lib/revalidate.ts`, `src/kit/ConfirmButton.tsx` (+ test, demo on `/kit`)
- Modify: every client component that calls a server action (find them: `grep -rl "'use client'" src | xargs grep -l "actions'"`), every `actions.ts` (the revalidate call only), `src/lib/action.ts` (+ test), `scripts/kitRule.ts` (+ test), `src/app/login/page.tsx`, `src/auth/access.ts`, `src/lib/useCloseGuard.ts`, `src/tasks/TaskDialog.tsx`, `CLAUDE.md`, `.claude/skills/architecture/SKILL.md`, `.claude/skills/kit/SKILL.md`

**Interfaces:**
- Produces:
  - `useAction<Input, Data>(action: (input: Input) => Promise<ActionResult<Data>>, opts?: { onDone?: (data: Data) => void }): { run: (input: Input) => Promise<boolean>; busy: boolean; message: string | null; fields: Record<string, string>; clear: () => void }`. `run` resolves `true` on ok. While one run is in flight a second `run` resolves `false` and calls nothing. A thrown or rejected action becomes `message: 'Something went wrong. Try again.'`. After the component unmounts, nothing is set.
  - `revalidateOffice(): void` in `src/lib/revalidate.ts`: `revalidatePath('/', 'layout')`. Every action calls it after a write, in place of its own list of paths.
  - `ConfirmButton({ label, confirmLabel, onConfirm, busy?, tone? }: { label: string; confirmLabel: string; onConfirm: () => void; busy?: boolean; tone?: 'danger' | 'plain' })`: the first press changes the label to `confirmLabel`; the second press calls `onConfirm`; Escape, blur or four seconds puts it back.

- [ ] **Step 1: `useAction`**, tests first: ok calls `onDone` with the data and clears the message; a failure sets `message` and `fields`; a second `run` during the first calls the action once; a rejected action gives the fixed message; unmount during a run sets nothing (no act warning).
- [ ] **Step 2: Convert every caller** to `useAction`, one tool per commit (tasks, projects, calendar, links, notes, expenses, settings, account). No component keeps its own busy or message state for an action. Behaviour is unchanged: the browser tests pass untouched.
- [ ] **Step 3: `ConfirmButton`** in the kit with tests for the three ways back. Replace `ConfirmRemove`, `ConfirmDelete` and the task dialog's two-press Delete with it. A failure that arrives after the confirm is shown where the button is, not lost when the confirm closes.
- [ ] **Step 4: `revalidateOffice`** replaces each tool's own revalidate list.
- [ ] **Step 5: The parked findings**, each with a test:
  - `failureLine` for an error that is not a database error gives its name and the first line of its stack that is inside `src/`, and for a database error adds the constraint name. Still never the parameters, the message or the cause's message.
  - The email-template check also refuses `export … from` and `require(`.
  - `signedIn()` on the login page calls `unstable_rethrow` first.
  - `requireSection` sends a signed-out person to `/login?callbackUrl=<the path they asked for>` (through `safeCallbackUrl`'s rules).
  - The unsaved-changes notice goes away once the dialog matches what it opened with, a picker change included; `TaskDialog` compares against a snapshot taken when it opened, not the live prop.
- [ ] **Step 6: `CLAUDE.md` loses its route detail** to the architecture skill and ends under 5,000 characters. The architecture skill gains "Calling an action from a component" (the hook, the confirm button, `revalidateOffice`).
- [ ] **Step 7:** `npm run check`, `npm run e2e`, `npm run build:check`. Commit.

---

### Task 3: The stage's tables

**Files:**
- Create: `migrations/0002_orders.sql`
- Modify: `src/db/schema.ts`, `scripts/verify-schema.ts`, `.claude/skills/architecture/SKILL.md`

**Interfaces:**
- Produces (drizzle exports in `src/db/schema.ts`, same names, constraints and indexes as the SQL): `sessionCutoffs`, `orders`, `orderItems`, and the constants `ORDER_SOURCES = ['manual', 'legacy', 'stripe', 'custom_link']`, `DELIVERIES = ['shipping', 'local_delivery', 'pickup']`, `PAID_VIAS = ['shopify', 'cash', 'transfer', 'stripe', 'other']`, `ITEM_STATES = ['to_build', 'building', 'ready', 'delivered']`.

- [ ] **Step 1: Write `migrations/0002_orders.sql`**, plain `create table`, every `check` and index named:

| table | columns |
|---|---|
| `session_cutoffs` | `user_id varchar(255) primary key references users(id) on delete cascade`, `valid_after timestamptz not null` |
| `orders` | `id varchar(255) primary key`; `number integer generated always as identity unique`; `source varchar(20) not null` (check: `ORDER_SOURCES`); `customer_name text not null`; `customer_email text not null default ''`; `delivery varchar(20) not null default 'shipping'` (check: `DELIVERIES`); `address text not null default ''`; `channel text not null default ''`; `shipping_cents integer not null default 0` (check `>= 0`); `tax_cents integer not null default 0` (check `>= 0`); `placed_day date not null`; `paid_day date`; `paid_via varchar(20)` (check: null or in `PAID_VIAS`); `due_day date`; check `(paid_day is null) = (due_day is null)`; `cancelled_at timestamptz`; `project_id varchar(255) not null unique references projects(id)`; `legacy_sale_id varchar(255) unique`; `created_at`, `updated_at timestamptz not null default now()` |
| `order_items` | `id varchar(255) primary key`; `order_id varchar(255) not null references orders(id) on delete cascade` (indexed); `position integer not null default 0`; `title text not null`; `collection text not null default ''`; `quantity integer not null default 1` (check 1 to 999); `unit_cents integer not null` (check 0 to 999999999); `from_stock boolean not null default false`; `state varchar(20) not null default 'to_build'` (check: `ITEM_STATES`); `task_id varchar(255) unique references tasks(id) on delete set null`; `legacy_sale_id varchar(255) unique`; `created_at`, `updated_at` |

- [ ] **Step 2: Declare them in `src/db/schema.ts`** under the stage 2 tables, with a comment naming the file. Add the three tables to `scripts/verify-schema.ts` (zero rows selected from each through drizzle).
- [ ] **Step 3: Apply to both copies.** Dry run, then `--apply --host <label>`, for the copy and for `--e2e`. Then `npx tsx scripts/verify-schema.ts` against each. Paste the dry runs' lists and the verify output in the report (labels only).
- [ ] **Step 4:** `npm run check`. Architecture skill: the three tables in one line each. Commit.

---

### Task 4: A password change ends sessions

Amended during the build (2026-12-10). The first design stamped the token with a sign-in time and compared it to a cutoff time; review showed that no comparison of times is exact (a sign-in that reads the old hash just before the change commits is stamped after it). The design below replaced it.

**Files:**
- Create: `src/auth/cutoff.ts` (+ test), `src/settings/passwordStatement.ts`
- Modify: `src/auth/options.ts`, `src/auth/access.ts`, `src/settings/actions.ts`, `src/settings/PasswordForm.tsx`, `src/app/login/page.tsx`, `src/app/(office)/layout.tsx`, `tests/e2e/session.ts`, `tests/e2e/settings.spec.ts`, `.claude/skills/settings/SKILL.md`

**Interfaces:**
- Consumes: `sessionCutoffs` (Task 3); `useAction` (Task 2).
- Produces: `passwordProof(passwordHash: string, secret: string): string` (HMAC-SHA256 of the stored hash keyed with the signing secret, base64url, 22 characters) and `sessionStillValid(tokenProof: string | undefined, currentProof: string, hasCutoff: boolean): boolean` in `src/auth/cutoff.ts`: `true` for a string proof equal to the current one; for no proof, `true` only when the user has no cutoff row; otherwise `false`.

- [ ] **Step 1: The rule**, tests first, as a table of cases.
- [ ] **Step 2: Prove the hash.** At sign-in the token gets `passwordProof` of the hash the password was just checked against, once. It never reaches the browser's session object or a log, and nothing on the client can set it.
- [ ] **Step 3: Check it on every request.** `getSessionUser` reads the user's current hash with the user's row (one statement; the hash never leaves the function) and returns null unless `sessionStillValid`. A session proves one stored hash; a change replaces the hash; so there is no window.
- [ ] **Step 4: Write the cutoff with the password.** `changeOwnPassword` and `resetUserPassword` set the new hash and upsert the user's `session_cutoffs` row in one statement. The row's only job is to end tokens that carry no proof (sessions from before this shipped, the old admin's included).
- [ ] **Step 5: After your own change** the form signs you out and the sign-in page says `Password changed. Sign in with the new one.` (a fixed message chosen by a query flag, never text from the address).
- [ ] **Step 6: Browser test:** two contexts signed in as the test creator; one changes the password; the other's next page load lands on `/login`; signing in with the new password works; the old one does not. The spec restores the test user's password and deletes its cutoff row, each step whatever the other does.
- [ ] **Step 7:** Checks. Settings skill: the proof, the cutoff row's one job, and that labs issues its own tokens and is not changed. Commit.

---

### Task 5: Orders, unpaid: the list, the page, the lines

**Files:**
- Create: `src/orders/order.ts`, `money.ts`, `rules.ts` (each + test), `queries.ts`, `actions.ts`, `OrderList.tsx`, `NewOrderButton.tsx`, `CustomerCard.tsx`, `ItemsCard.tsx`, `ItemDialog.tsx`, `MoneyCard.tsx`, `OrderActions.tsx`, `src/kit/Facts.tsx` (+ test, demo), `src/app/(office)/orders/[id]/page.tsx`, `tests/e2e/orders.spec.ts`, `.claude/skills/orders/SKILL.md`
- Create (placeholders, an empty state each, behind the same guard and tabs): `src/app/(office)/orders/schedule/page.tsx`, `src/app/(office)/orders/numbers/page.tsx`
- Modify: `src/app/(office)/orders/page.tsx`, `src/projects/queries.ts`, `src/projects/actions.ts`, `src/app/(office)/projects/[id]/page.tsx`, `src/tasks/actions.ts`, `src/tasks/queries.ts`, `src/tasks/TaskList.tsx`, `tests/e2e/database.ts`, `CLAUDE.md`, `.claude/skills/projects/SKILL.md`

**Interfaces:**
- Consumes: Task 2's hook and button; Task 3's tables; the project page's parts (`ProjectTasks`, `ProjectLinks`, `ProjectNotes`) and `listOpenTasks({ projectId })`, `countDoneTasks`, `listPeople`.
- Produces:
  - `src/orders/order.ts`: `type ItemState`, `type Delivery`, `type PaidVia`; `type OrderItem = { id: string; title: string; collection: string; quantity: number; unitCents: number; fromStock: boolean; state: ItemState; taskId: string | null }`; `type Order = { id: string; number: number; source: OrderSource; customerName: string; customerEmail: string; delivery: Delivery; address: string; channel: string; shippingCents: number; taxCents: number; placedDay: Day; paidDay: Day | null; paidVia: PaidVia | null; dueDay: Day | null; cancelled: boolean; projectId: string; items: OrderItem[] }`; `COLLECTIONS = ['Tiled', 'Warped', 'Posé', 'Blob', 'Lighting', 'Custom']`; `CHANNELS = ['Flea', 'Personal', 'Outreach', 'Ads', 'Website']`; `orderLabel(number: number, customerName: string): string` giving `Order 23 · Sarah K.`.
  - `src/orders/money.ts`: `MAX_ORDER_CENTS = 999_999_999`; `lineCents(item: { quantity: number; unitCents: number }): number`; `totalsOf(order: { items: readonly { quantity: number; unitCents: number }[]; shippingCents: number; taxCents: number }): { subtotalCents: number; shippingCents: number; taxCents: number; totalCents: number }`.
  - `src/orders/rules.ts`: `type OrderStatus = 'unpaid' | 'to_make' | 'delivered' | 'cancelled'`; `orderStatus(order: Pick<Order, 'cancelled' | 'paidDay' | 'items'>): OrderStatus` (cancelled first; then unpaid; `delivered` only when there is at least one item and every item is delivered); `dueDayFor(paidDay: Day, leadDays: number): Day`.
  - `src/orders/queries.ts`: `listOrders(): Promise<OrderSummary[]>` where `OrderSummary = { id; number; customerName; status: OrderStatus; itemsLine: string; totalCents: number; placedDay: Day; paidDay: Day | null; dueDay: Day | null }`; `getOrder(id: string): Promise<Order | null>`.
  - `src/orders/actions.ts`: `createOrder({ customerName })` → `{ id }`; `saveOrderDetails({ id, customerName, customerEmail, delivery, address, channel })`; `saveOrderMoney({ id, shippingCents, taxCents })`; `addOrderItem({ orderId, title, unitCents })` → `{ id }`; `updateOrderItem({ id, title, collection, quantity, unitCents, fromStock })`; `removeOrderItem({ id })`; `deleteOrder({ id })`. Each `(input: unknown) => Promise<ActionResult<…>>`.
  - `src/projects/queries.ts`: `getProject` gains `orderId: string | null`; `listProjects` and `listProjectNames` leave out any project an order points at.
  - `src/tasks/queries.ts`: `TaskRow` gains `orderId: string | null` (the order whose project holds the task).
  - `tests/e2e/database.ts`: `deleteOrdersNamed(prefix: string)` (the orders, their lines, their projects and those projects' tasks).

- [ ] **Step 1: The pure rules**, tests first. `totalsOf`: two lines `2 × $450` and `1 × $60.50`, shipping `$80`, tax `$0` gives subtotal `96050`, total `104050`; an empty order is all zeros. `dueDayFor('2025-01-31', 30)` is `'2025-03-02'`; `dueDayFor('2028-01-31', 30)` is `'2028-03-01'`. `orderStatus`: a paid order with no items is `to_make`; one item of two delivered is `to_make`; cancelled wins over everything.
- [ ] **Step 2: `createOrder`** writes the project and the order together (one `sql.transaction`): `source 'manual'`, `placed_day` today in the studio's zone, and the project named `orderLabel(number, name)`; the number is the database's, so the name is set from the inserted row inside the same transaction. Limits: name 1 to 200 characters, email empty or one that parses and is at most 320, address at most 2,000, channel at most 100, item title 1 to 300, collection at most 100.
- [ ] **Step 3: The other actions.** `saveOrderDetails` rewrites the project's name when the customer's name changes, in the same write. `saveOrderMoney` and the item actions refuse a result whose `totalCents` passes `MAX_ORDER_CENTS` (`That is more than an order can hold.`). `addOrderItem` puts the line last. `deleteOrder` refuses an order that is paid (`A paid order cannot be deleted. Cancel it instead.`; one marked not paid after all can be deleted), and otherwise deletes the order and its project in one transaction. Unit tests for every validation message; the database paths are covered in Step 7.
- [ ] **Step 4: An order's project is the order's.** `listProjects`, `listProjectNames` leave them out. `/projects/[id]` for one: a viewer who can see orders is redirected to `/orders/<orderId>`; anyone else gets `notFound()`. In `src/projects/actions.ts`: `renameProject`, `setProjectDone` and `deleteProject` refuse an order's project for everyone (`This belongs to an order.`); the notes and link actions on one are refused for a role that cannot see orders (`Not allowed.`), the check made in the write's own `WHERE` or read first in the same action. `addTask` and `updateTask` refuse to put a task into an order's project for a role that cannot see orders. Guard literals stay as they are (`projects`, `home`).
- [ ] **Step 5: The pages.** `/orders`: `PageHeader` with `Tabs` (Orders `/orders`, Schedule `/orders/schedule`, Numbers `/orders/numbers`; the last two render an empty state until their tasks) and a primary **New order** button that asks for the customer's name in a dialog, creates the order and opens it. The list is one `List` grouped Unpaid, To make, Delivered, Cancelled (a group with no rows is not shown; Delivered and Cancelled newest first, the others oldest first): number, customer, the lines in a few words (`Chuck, Green` or `Chuck, Green and 2 more`), total, and the day that matters (placed for unpaid, due for to make, paid for delivered). A row opens the order.
  `/orders/[id]`: title `orderLabel`, a status `Pill`. Three cards on top: **Customer** (kit `Facts`: name, email, delivery, address, came from; an Edit button opens a dialog with those fields, delivery as `Segmented` Shipping / Local delivery / Pickup, came from as a `Select` of `CHANNELS` plus any value already stored), **Items** (a `List`: item, collection, quantity, price each, line total; one line to add: item, price, Enter; a row opens `ItemDialog` with title, collection as a `Select` of `COLLECTIONS` plus any stored value, quantity, price, From stock `Toggle`, and Remove through `ConfirmButton`), **Money** (`Facts`: subtotal, shipping, tax, total; Edit opens shipping and tax as `MoneyField`s). Under them the project's parts for `order.projectId`: `ProjectTasks`, `ProjectLinks`, `ProjectNotes`. An actions menu holds Delete order (unpaid only, `ConfirmButton`). `Facts({ rows: { label: string; value: ReactNode }[] })` is the new kit part: a quiet two-column label and value list.
- [ ] **Step 6: The to-do list's label.** A task whose `orderId` is set shows its project name as a link to `/orders/<orderId>` for a viewer who can see orders, and as plain text for anyone else (`TaskList` takes `canOpenOrders: boolean`; Home, `/tasks` and the project page pass `canSee(user.role, 'orders')`).
- [ ] **Step 7: Browser tests** (`tests/e2e/orders.spec.ts`, rows prefixed `E2E orders: `): an admin makes an order, adds two lines, sets shipping, sees the total `$1,040.50` on the page and in the list under Unpaid, renames the customer and sees the to-do label follow, deletes the order and its project is gone from the database. As the creator: `/orders` and `/orders/<id>` redirect home; `/projects/<the order's project id>` is not found; the order's project is in no project picker; calling `saveOrderDetails`, `deleteOrder`, `saveProjectNotes` (on the order's project) and `addTask` (into it) through the page's action endpoints is refused and changes nothing. As admin: `renameProject` and `deleteProject` on the order's project are refused.
- [ ] **Step 8:** Checks. Write `.claude/skills/orders/SKILL.md` (what an order is, the files, the rules above, the traps: the project is the order's; the number is the database's). One line in `CLAUDE.md`. Commit.

---

### Task 6: Paid: the due day and the build tasks

**Files:**
- Create: `src/orders/buildTasks.ts` (+ test), `src/orders/PaidDialog.tsx`
- Modify: `src/orders/actions.ts`, `rules.ts` (+ test), `queries.ts`, `MoneyCard.tsx`, `OrderActions.tsx`, `ItemDialog.tsx`, `src/settings/queries.ts`, `src/settings/actions.ts`, `src/settings/LeadTimeCard.tsx`, `src/tasks/actions.ts`, `src/tasks/TaskDialog.tsx`, `src/tasks/queries.ts`, `tests/e2e/orders.spec.ts`, the `orders`, `tasks` and `settings` skills

**Interfaces:**
- Consumes: Task 5's order types and actions; `getLeadTimeDays()`.
- Produces:
  - `src/orders/buildTasks.ts`: `buildTaskTitle(item: { title: string; quantity: number }): string` (`Build Chuck, Green`; `Build 4 × Mateo chair`); `type BuildItem = { id: string; title: string; quantity: number; fromStock: boolean; state: ItemState; taskId: string | null; taskOpen: boolean | null }` (`taskOpen` null when there is no task); `planBuildTasks(order: { paid: boolean; cancelled: boolean; dueDay: Day | null; items: readonly BuildItem[] }): { create: { itemId: string; title: string; dueDay: Day }[]; remove: string[] }`.
  - `src/orders/actions.ts`: `markOrderPaid({ id, paidDay, paidVia })`, `markOrderUnpaid({ id })`, `setOrderDueDay({ id, dueDay })`, `cancelOrder({ id })`.
  - `src/settings/queries.ts`: `BUILD_OWNER_KEY = 'build_owner_id'`; `getBuildOwnerId(): Promise<string | null>` (null when unset or when no user has that id). `src/settings/actions.ts`: `saveBuildOwner({ userId: string | null })`.
  - `TaskRow` gains `buildItemId: string | null` (the order line whose build task this is).

- [ ] **Step 1: `planBuildTasks`**, tests first. Not paid, or cancelled: `create` is empty and `remove` holds every open linked task. Paid: a line that is not from stock, has no task and is `to_build` or `building` is created with `buildTaskTitle` and the order's due day; a from-stock line's open task is removed; a line that already has a task, open or finished, creates nothing; a `ready` or `delivered` line with no task creates nothing; finished tasks are never in `remove`.
> **As built (amended after the task's review, 2026-12-09):** Steps 2 to 4 describe a plan made from a read and applied per line. That was replaced. Every order write that can change build tasks is one batch: the order row locked (`select … for update`), a guarded write, then a reconcile in SQL that removes the open build tasks the order should not have and makes the missing ones. `planBuildTasks` stays as the pure rule, tied to the SQL by a real-database test. The task side takes the same lock first. See `.claude/skills/orders/SKILL.md`.

- [ ] **Step 2: `markOrderPaid`.** Refuses an order with no lines (`Add an item first.`), a cancelled order, and a day after today. It sets `paid_day`, `paid_via` and `due_day = dueDayFor(paidDay, await getLeadTimeDays())` with `where paid_day is null`, and creates the planned build tasks in the same transaction, each owned by `getBuildOwnerId()`, in the order's project. Each task is created by a statement that first claims the line (`update order_items set task_id = … where id = … and task_id is null`) and inserts the task only when the claim took a row, so a second run makes nothing. A from-stock line that is `to_build` or `building` becomes `ready`.
- [ ] **Step 3: The other three.** `markOrderUnpaid` is refused unless every line is `to_build` (or from stock and `ready`) with no finished build task (`Work has started. Cancel the order instead.`); it clears the three paid columns and removes the open build tasks. `setOrderDueDay` (paid orders only) sets the day and moves every open build task of the order to it; finished ones keep theirs. `cancelOrder` sets `cancelled_at` and removes the open build tasks; it is final, and the page says so before the second press.
- [ ] **Step 4: Lines on a paid order.** `addOrderItem`, `updateOrderItem` and `removeOrderItem` on a paid, uncancelled order end by applying `planBuildTasks` in the same transaction; `updateOrderItem` also retitles the line's open build task when the title or quantity changed; turning From stock on makes a `to_build` or `building` line `ready`, turning it off makes a `ready` line `to_build`. `removeOrderItem` refuses the last line of a paid order (`A paid order keeps at least one item.`) and removes the line's open build task.
- [ ] **Step 5: A build task is the order's.** In `src/tasks/actions.ts`: `deleteTask` refuses a task a line points at (`This is an order's build task. Mark the item From stock on the order.`); `updateTask` leaves such a task's project and repeat as they are, whatever it is sent. `TaskDialog` hides Project, Repeat and Delete for a task whose `buildItemId` is set, and says `Build task for <order label>`.
- [ ] **Step 6: Settings.** The lead-time card becomes **Orders**: the lead time, and **Build tasks go to** (a `Select` of the people, with Nobody). `saveBuildOwner` refuses an id that is not a user.
- [ ] **Step 7: The page.** The Money card shows, for an unpaid order, one primary **Mark paid** (dialog: the day, today by default; how: Shopify, Cash, Transfer, Other); for a paid one `Paid Dec 5 by transfer` and `Due Jan 4`, with the due day editable in place through `DateField`, and **Not paid after all** in the actions menu. Cancel order sits in the actions menu behind `ConfirmButton` (`Cancel for good?`).
- [ ] **Step 8: Tests.** Unit: every refusal message. Browser: an admin marks a two-line order paid on a chosen day and sees the due day 30 days on, two build tasks in the order's to-dos and in Everyone's list, owned by the build owner the spec set (and restores after); firing `markOrderPaid` twice at once through the action endpoint leaves two build tasks, not four (Review Focus 1); changing the due day moves both tasks; finishing one, then changing the due day again, moves only the open one (Review Focus 2); making a line From stock removes its task; Not paid after all is refused once a task is finished; Cancel removes the open task and keeps the finished one; the task dialog of a build task has no Delete.
- [ ] **Step 9:** Checks. Skills. Commit.

---

### Task 7: The Schedule, and the To build card

**Files:**
- Create: `src/orders/ScheduleList.tsx`, `src/home/ToBuildCard.tsx`, `tests/e2e/schedule.spec.ts`
- Modify: `src/orders/rules.ts` (+ test), `queries.ts`, `actions.ts`, `src/tasks/actions.ts`, `src/app/(office)/orders/schedule/page.tsx`, `src/app/(office)/page.tsx`, the `orders`, `tasks` and `home` skills

**Interfaces:**
- Consumes: Task 6.
- Produces:
  - `src/orders/rules.ts`: `stateAfterTask(state: ItemState, event: 'completed' | 'reopened'): ItemState` (`completed`: `to_build` and `building` become `ready`, the rest stay; `reopened`: every state becomes `building`); `taskAfterState(state: ItemState): 'done' | 'open'` (`ready` and `delivered` are `done`).
  - `src/orders/queries.ts`: `type ScheduleRow = { itemId: string; orderId: string; orderNumber: number; customerName: string; title: string; quantity: number; fromStock: boolean; state: ItemState; paidDay: Day; dueDay: Day }`; `listSchedule(): Promise<{ toMake: ScheduleRow[]; delivered: ScheduleRow[] }>` (lines of paid, uncancelled orders; `toMake` is every line not delivered, by due day then order number; `delivered` is the 30 most recently paid); `listToBuild(limit: number): Promise<ScheduleRow[]>` (the first `limit` of `toMake` that are `to_build` or `building`).
  - `src/orders/actions.ts`: `setItemState({ id, state })`.

- [ ] **Step 1: The two rules**, tests first, as a table of every state against every event.
- [ ] **Step 2: `setItemState`** (paid, uncancelled orders only) writes the state and, in the same transaction, completes the line's open build task when `taskAfterState` is `done`, or reopens its finished one when it is `open`. A line with no task just changes state.
- [ ] **Step 3: The task side.** `completeTask` and `reopenTask` in `src/tasks/actions.ts` move the line that points at the task by `stateAfterTask`, in the same statement or transaction as the task's own write. A task no line points at behaves exactly as before, and the repeat test of stage 2 still passes.
- [ ] **Step 4: `/orders/schedule`:** one `List`, groups **To make** and **Delivered**: customer (opens the order), item (`4 × Mateo chair`; a quiet `From stock` pill when it is), bought on, due on (in the overdue colour the to-do list uses when past and not ready), and the state as a `Select` in the row that saves on change. An empty schedule says `Nothing to make.`
- [ ] **Step 5: Home.** `ToBuildCard`: the next five lines to make (item, customer, due), each opening its order, with a link to the Schedule; shown only to a viewer who can see orders, and read only for them (a creator's Home runs no order query).
- [ ] **Step 6: Browser tests** (Review Focus 3): on a paid order, ticking the build task on Home turns the line Ready on the Schedule; setting the line back to Building reopens the task in the to-do list; setting it Delivered completes it again and the line moves to Delivered; the order's status pill reads Delivered once every line is. The creator's Home has no To build card.
- [ ] **Step 7:** Checks. Skills. Commit.

---

### Task 8: Numbers, and the Sales card

**Files:**
- Create: `src/orders/numbers.ts` (+ test), `src/orders/NumbersView.tsx`, `src/kit/BarChart.tsx` (+ test, demo), `src/home/SalesMonthCard.tsx`, `tests/e2e/numbers.spec.ts`
- Modify: `src/orders/queries.ts`, `src/expenses/queries.ts` (a read only), `src/app/(office)/orders/numbers/page.tsx`, `src/app/(office)/page.tsx`, the `orders`, `kit` and `home` skills

**Interfaces:**
- Consumes: Task 5's types; `listExpenses`, `expenseYears`.
- Produces:
  - `src/orders/numbers.ts` (pure): `type PaidLine = { paidDay: Day; collection: string; channel: string; cents: number; orderId: string }`; `type Spend = { day: Day; cents: number }` (money out, positive); `numbersFor(year: number, lines: readonly PaidLine[], spend: readonly Spend[]): { months: { month: number; revenueCents: number; expenseCents: number }[]; byCollection: { name: string; cents: number; orders: number }[]; byChannel: { name: string; cents: number; orders: number }[]; revenueCents: number; expenseCents: number; orders: number; averageCents: number }`. `months` always has twelve entries. An empty collection or channel is named `Not set`. `orders` counts distinct orders; `averageCents` is revenue over orders, rounded, and 0 with no orders. The two breakdowns are largest first.
  - `src/orders/queries.ts`: `listPaidLines(): Promise<PaidLine[]>` (every line of a paid, uncancelled order; `cents` is quantity times price); `orderYears(): Promise<number[]>`.
  - `BarChart({ label, series, groups, format }: { label: string; series: { name: string; tone: 'green' | 'neutral' }[]; groups: { label: string; values: number[] }[]; format: (value: number) => string })`: grouped vertical bars drawn with kit styles, each bar's value readable by a screen reader and on hover, a legend, and no axis clutter. Zero everywhere draws flat bars, not an error.

- [ ] **Step 1: `numbersFor`**, tests first, with the carried sales' real shape as the fixture (amounts only): lines paid in 2025 summing by month to Jan `133500`, Feb `10000`, Mar `37500`, Apr `45000`, May `35000`, Jun `110000`, Jul `116000`, Aug `50000`, Oct `130000`, Dec `55000`, the rest `0`; year 2026 gives Dec `205000` and nothing else; a line paid `2025-12-31` is in December 2025 and one paid `2026-01-01` is in January 2026; two lines of one order count as one order.
- [ ] **Step 2: The reads.** Revenue leaves out shipping, tax, unpaid and cancelled orders. Spend is each expense that is money out, as a positive amount, on its stored day (the expenses skill's date rule).
- [ ] **Step 3: `BarChart`** in the kit, with the demo on `/kit` (twelve months, two series) and tests: the right number of bars, each with its formatted value in its accessible name, all-zero input.
- [ ] **Step 4: `/orders/numbers`:** a year switch (`Tabs` by year from `orderYears()` and `expenseYears()` together, newest first, in the address as `?year=`; a year that is not a four-digit number in that list falls back to the newest), four `Stat`s (Revenue, Expenses, Orders, Average order), the chart (Revenue beside Expenses by month), then two quiet lists: By collection and By where it came from (name, orders, revenue).
- [ ] **Step 5: Home.** `SalesMonthCard`: this month's revenue as a `Stat`, with the order count as its note, linking to Numbers. Only for a viewer who can see orders, and read only for them.
- [ ] **Step 6: Browser test:** an `E2E orders: ` order paid today for `$1,234` raises this year's Revenue stat and this month's bar by exactly that, and the Home card with it; cancelling it takes it back out. The spec reads the figures before and after and compares the difference, so real rows in the tests' copy do not matter.
- [ ] **Step 7:** Checks. Skills. Commit.

---

### Task 9: The old sales carried over

**Files:**
- Create: `src/carryover/sales.ts` (+ test), `scripts/carry-over-sales.ts`
- Modify: `scripts/carryOver.ts` (+ test), `scripts/carryOverDatabase.ts`, `.claude/skills/carry-over/SKILL.md`, `docs/swap-checklist.md`, `tests/e2e/` (one spec for the write path, as stage 2's `add-expenses.spec.ts` did)

**Interfaces:**
- Consumes: the tables; `dueDayFor`, `buildTaskTitle`, `orderLabel`; the carry-over runner (`runCarryOver`, `CarryOverDeps`, `PlanLine`), whose `Noun` gains `'sales'`.
- Produces (`src/carryover/sales.ts`, pure):
  - `type OldSale = { id: string; name: string; productName: string | null; collectionName: string | null; colorName: string | null; revenueCents: number | null; placedAt: string; createdAt: string; deliveryMethod: string; channelName: string | null; status: string; notes: string | null; subtasks: { text: string; completed: boolean }[] }` (`placedAt` and `createdAt` are the stored timestamps read as ISO text ending `Z`).
  - `groupSales(sales: readonly OldSale[]): OldSale[][]`: sales with the same trimmed, case-folded name, the same typed day, status, delivery method and channel are one group; groups come out by typed day, then by the earliest `createdAt` in the group.
  - `type NewLegacyOrder = { order: {…the orders columns except number}; project: { id; notes }; items: {…order_items columns}[]; tasks: { id; title; dueDay: Day | null; completed: boolean; itemId: string | null }[] }`.
  - `mapSaleGroup(group: readonly OldSale[], opts: { leadDays: number; buildOwnerId: string | null }): { order: NewLegacyOrder } | { skip: string }`.

- [ ] **Step 1: The mapper**, tests first:
  - The typed day is the UTC date of `placedAt`: `2025-07-11T00:00:00Z` and `2025-07-11T19:00:00Z` are both `2025-07-11` (Review Focus 5).
  - `fulfilled`: paid on the typed day, `paid_via` null, due `dueDayFor(day, leadDays)`, every line `delivered`, no tasks.
  - `dead`: not paid, no due day, `cancelled_at` set to the typed day at noon UTC, lines `to_build`, no tasks. It never counts as revenue.
  - `in_progress` and `not_started`: paid on the typed day, due a lead time later, lines `building` and `to_build`, one open build task per line with `buildTaskTitle`, owned by `buildOwnerId`; each subtask becomes a task in the project, finished if it was.
  - On a `fulfilled` or `dead` sale the subtasks go into the project's notes as lines (`[x] text`, `[ ] text`) under the sale's own notes.
  - A line: title is the product's name, then `, <colour name>` when there is one; `collection` is the collection's name; quantity 1; `unit_cents` is the sale's revenue (a null revenue is 0 and the plan line says so); `legacy_sale_id` is the sale's id. The order's `legacy_sale_id` is its first sale's id. `source 'legacy'`, email and address empty, shipping and tax 0, `channel` the channel's name or empty.
  - Delivery `shipping` stays; `local` becomes `local_delivery`; anything else skips the group, naming the value.
  - A status outside the four skips the group, naming it. A two-sale group makes one order with two lines.
- [ ] **Step 2: The script**, on the stage 2 pattern (`scripts/carry-over-todos.ts`): the same first line, `--apply --host <label>`, `--production`. It reads the old rows (colour names come from the collection's `available_colors` by the sale's hex), plans, and prints one line per order by sale id, item, day and amount, never a customer's name; then totals: orders, lines, by status, build tasks, and revenue by month for every year. Orders are inserted in group order, in one `sql.transaction` with their projects, lines and tasks, so numbers follow the days; a group whose first sale id is already an order's `legacy_sale_id` is left alone, so a second run adds nothing. The build owner is `getBuildOwnerId()`'s setting; when it is unset and an open sale exists the script requires `--owner "<first name>"`, matched as the to-do carry-over matches names, and on apply stores it as the setting too. No match, or two matches, stops the run before anything is written.
- [ ] **Step 3: The write path, tested for real** on the tests' copy with invented old rows the spec inserts into `sales` and friends under ids starting `e2e-sale-` and removes afterwards (the one place a test writes an old table, and only on the tests' copy; say so in the spec's header): both orders written; a batch with one bad row writes nothing; a second run adds nothing.
- [ ] **Step 4: Dry run on the copy.** Expected on today's copy: 22 sales and 22 lines; 20 orders when both same-day pairs merge (17 delivered orders holding 19 lines, two of them two-line), 1 cancelled, 2 open orders of one line each; 2 build tasks due `2027-01-04`; a pair that differs in delivery or channel stays two orders and is named in the report; revenue by month as Review Focus 5 lists, `$9,270` in all. Anything else is reported, not adjusted to fit.
- [ ] **Step 5: Apply on the copy** (`--apply --host <the copy's label> --owner "<name>"`, the name being the one the stage 2 to-do carry-over gave the most to-dos; if the setting is already set, no `--owner`). Run it again and confirm it adds nothing. Paste both runs' totals in the report.
- [ ] **Step 6: The runbook.** The carry-over skill gains the sales script in every place the other two appear (the production steps, the label comparison, the undo statements: delete the tasks, lines, orders and projects that hang from a `legacy_sale_id`, in that order, each statement written out). The swap checklist's "three carry-overs" line names the script.
- [ ] **Step 7:** Checks. Commit.

---

### Task 10 (orchestrator): Review, rehearsal, checkpoint

- [ ] Whole-branch review on the most capable model; one fix wave; one scoped re-check.
- [ ] Rehearsal: a throwaway Neon branch of production (`swap-rehearsal`, created with `--no-secrets`); `migrate`, then the three carry-overs, dry and applied, against that branch only, by the runbook's commands; totals recorded; the branch deleted. Production itself is not written.
- [ ] `docs/swap-checklist.md` brought up to date; push `rebuild`; the preview builds.
- [ ] Checkpoint with Dylan on `http://127.0.0.1:3100`: Orders with his real sales, the two open orders and their build tasks on his to-do list, the Schedule, Numbers against what he remembers, Settings. Every ruling listed with its cost. The swap is his call and is not started here.
