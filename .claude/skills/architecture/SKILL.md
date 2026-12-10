---
name: architecture
description: Use when finding your way around the admin, adding a tool or a page, touching sign-in or roles, adding an API route or server action, or changing the database schema
---

# Architecture

What the app is, who uses it and how the work is staged: `docs/superpowers/specs/2026-12-06-admin-rebuild-design.md`. Stage 1's plan: `docs/superpowers/plans/2026-12-06-admin-stage-1-foundation-and-kit.md`.

## File layout

```
src/app/layout.tsx, globals.css            root layout; the theme (labs' @theme block) and fonts
src/app/not-found.tsx                      any unknown address
src/app/global-error.tsx                   what shows if the root layout itself fails (its own html and body; never the error)
src/app/login/page.tsx, LoginForm.tsx      sign-in (navigate.ts: the full navigation after it); the page sends a real user on
src/app/api/auth/[...nextauth]/route.ts    the next-auth handler
src/app/(office)/layout.tsx                signed-in shell: the bar, ToastProvider, <main>
src/app/(office)/page.tsx                  Home
src/app/(office)/error.tsx                 what a failed office page shows (never the error's message)
src/app/(office)/loading.tsx               what shows under the bar while an office page loads (the kit's Loading)
src/app/(office)/{projects,calendar,orders,products,expenses,settings,account}/page.tsx
src/app/(office)/tasks/page.tsx, tasks/done/page.tsx    the full to-do list, Open and Done (from the Home card; not in the bar)
src/app/(office)/projects/[id]/page.tsx, projects/done/page.tsx   one project; the done ones
src/app/(office)/kit/page.tsx              every kit part on one page (admin only)
src/middleware.ts                          the sign-in guard
src/auth/roles.ts                          Role, SessionUser, roleOf (pure)
src/auth/credentials.ts                    normalizeEmail, verifyCredentials, passwordMatches (bcrypt); re-exports roles.ts
src/auth/sections.ts                       SECTIONS, canSee
src/auth/paths.ts                          public paths, safe callback URLs
src/auth/options.ts                        next-auth options (reads users)
src/auth/access.ts                         getSessionUser (reads the user's row), requireSection, requireSectionForAction, refusal (server only)
src/db/index.ts, schema.ts                 the drizzle client; every table in the shared database
src/tasks/                                 to-dos: queries, actions, TaskList, TaskDialog, QuickAdd, repeats (the tasks skill)
src/projects/                              projects, their links and notes, the project page's cards (the projects skill)
src/calendar/                              events, repeats (occurrences.ts), CalendarView, EventDialog (the calendar skill)
src/links/                                 the studio's quick links and LinksCard (the home skill)
src/notes/                                 a person's notes and NotesCard (the home skill)
src/home/                                  Home's This week card (the home skill)
src/expenses/                              expenses, their sign, the list, the dialog, the filter (the expenses skill)
src/carryover/                             the pure mappers from old to-dos and events (the carry-over skill)
src/types/next-auth.d.ts                   the session and token types
src/settings/                              users, roles, passwords and the lead time (the settings skill)
src/email-capture/                         the website's public subscribe endpoint (the email-capture skill)
src/app/api/email-capture/public/subscribe/route.ts   its route: public, the old admin's contract
src/lib/result.ts                          ActionResult, ok, fail: what every action returns (pure)
src/lib/action.ts                          failureOf: an action's catch, turned into what the person is told (server only)
src/lib/url.ts                             safeHttpUrl: a typed address, only if it is http or https (pure)
src/lib/useCloseGuard.ts                   useGuardedClose and useCloseGuard: a dialog with unsaved changes asks before it closes
src/kit/                                   every visual part (see the kit skill); COPIED.md; demos/
src/shell/nav.ts                           the bar's items by role, which one is current
src/shell/Navigation.tsx, AccountMenu.tsx  the bar and the account menu
scripts/kitRule.ts, verify-kit-rule.ts     the kit rule and its check
scripts/guards.ts, verify-guards.ts        every server action and route handler starts with await requireSectionForAction
next.config.ts                             security headers on every answer; no powered-by; distDir from NEXT_DIST_DIR (build:check); the webpack rule that sends Next's own React through the ping backport
scripts/reactPingBackport.cjs              the webpack loader: React 19.3's fix for a ping that lands mid-render, carried into the React Next 15.5 bundles; refuseTurbopack
scripts/reactPingMinimal.cjs               the stuck update at its smallest, on Next's own React, as shipped or through the loader (the test runs both)
scripts/build-check.ts                     npm run build:check: the build into .next-check, then that folder removed
tests/e2e/session.ts, *.spec.ts            Playwright: a minted session, the specs
tests/e2e/users.ts                         Playwright's global setup: refuses while the tests' database has migrations pending; the E2E users the minted sessions name, deleted after the run
tests/e2e/database.ts                      e2eDatabaseAddress, e2eDatabase (the tests' own database, through e2eDatabaseUrl), deleteTasksTitled, deleteProjectsNamed, deleteEventsTitled, deleteQuickLinksNamed, deleteNotesTitled, deleteExpensesNamed (by prefix), deleteE2EUserEmailed: a spec's own rows out
scripts/e2eDatabase.ts                     e2eDatabaseUrl: the tests' own database, only if E2E_ALLOWED_DB_HOST names it exactly and it is not the copy
scripts/e2e-server.ts                      npm run e2e's server: a production build into .next-e2e, next start on 127.0.0.1:3101, the folder removed after
migrations/NNNN_words.sql                  the database changes, hand-written, applied once each in name order
scripts/migrations.ts, migrate.ts          npm run migrate: pendingMigrations, checksumOf, changedMigrations, databaseLabel, requireHostForApply, safeErrorLine (pure), and the runner
eslint.config.mjs                          npm run lint: Next's core web vitals and TypeScript rules (flat config through FlatCompat)
scripts/verify-schema.ts                   run by hand after a migration: zero rows from each new table, and the lead time
```

## Sign-in and roles

- next-auth v4, credentials, JWT sessions for 30 days, the shared `users` table and the same `NEXTAUTH_SECRET` as labs. Login checks the email lower-cased and trimmed.
- The session reads the row: the token only names the user (its id). `getSessionUser` reads their `users` row on every request and hands back the row's name, email and role, so a role change or a removed user takes effect on the next request. No row, or no database, is signed out. The middleware stays token-only (it never imports the database): it only proves someone is signed in.
- The token still carries the role as stored at sign-in, as labs' tokens do; nothing here trusts it. Every read of a role goes through `roleOf`: exactly `admin` is `admin`, anything else (labs' `user`, empty, `ADMIN`) is `creator`.
- `canSee(role, section)`: `admin` sees every section; `creator` sees `home`, `projects`, `calendar` and `account` (their own password). A new section is added to `SECTIONS` in `src/auth/sections.ts` (and to `NAV_ITEMS` in `src/shell/nav.ts` if it belongs in the bar).
- The middleware sends a signed-out page request to `/login?callbackUrl=…` and answers a signed-out `/api/*` with 401. It checks no roles. It always lets `/login` through, signed in or not: a token can name a user whose row is gone, and bouncing `/login` to `/` on the token alone looped with the layout. The login page calls `getSessionUser()` and redirects to `safeCallbackUrl(callbackUrl)` only when a real user comes back (a relative redirect, so the host stays the one the browser used); a missing row, no database or a failed read shows the form.
- The `(office)` layout only proves someone is signed in. Every page calls `await requireSection('<section>')` itself, first.
- An API route or server action is protected one way only: its first statement is `await requireSectionForAction('<section>')` (or `const user = await …`), at top level or first inside `try`. That `try` must keep the refusal: it is the body's last statement, or its `catch` always ends in `return` or `throw` (it may do work first, such as logging or a rollback, as long as every path ends so), and a `finally` calls nothing (it runs after a refusal too). Parameter defaults may not call, await or construct anything: they run before the guard. That throws an `AccessError` (401 signed out, 403 for a role that may not), never redirects. A route handler turns it into its answer with `refusal`: `catch (e) { const refused = refusal(e); if (refused) return refused; throw e }`. Never `requireSection` there: it redirects.
- `scripts/verify-guards.ts` fails `check` and `build` on any action or handler that does not start that way. It parses each file with TypeScript's parser (so a comment or a string never counts) under `src/`, `.js` included, and checks, each on its own (with the `try`, `finally` and parameter rules above): every export of a file whose prologue is `'use server'`, every function whose own body starts with `'use server'`, and every `GET`/`POST`/`PUT`/`PATCH`/`DELETE`/`OPTIONS`/`HEAD` of a `route.*` anywhere under `src/app` (but `src/app/api/auth/`). The guard must be the named import from `@/auth/access`, unrenamed, and nothing in the file may declare that name again. An export it cannot follow (a re-export, `export *`, a function wrapped in a call, a destructured export) is reported, not trusted: write the function out in the file. A file under `src/pages/` is reported (this app has no Pages Router).
- What it cannot see, so review must: whether the section is the right one, and anything after the guard (an action that guards `home` and then writes orders passes). A route the outside world calls opts out only with `// public: <reason>` as its first line, and then checks its caller itself.
- `getSessionUser` is wrapped in React's `cache`: the layout and the page share one session read and one row read per request.
- `src/auth/roles.ts`, `sections.ts` and `paths.ts` have no next-auth, next, bcrypt or database imports, so client code may import from them. `access.ts`, `options.ts` and `src/db/index.ts` start with `import 'server-only'`; client code and the middleware never import them.
- A sign-in whose user lookup fails (no database, or it throws) logs one fixed line, `Sign-in: the user lookup failed`, and the person sees the usual refusal. Only next-auth's credentials refusal (401, `CredentialsSignin`) shows "Wrong email or password."; a request that fails, or any other answer, shows "Could not reach the server. Try again."
- Users are stored with lower-case emails. Labs matches the stored email exactly, so a user added with capitals could sign in here and not there.
- `tests/e2e/session.ts` mints a session cookie from `.env.local`'s development `NEXTAUTH_SECRET`, for a local host only. The live secret is only in Vercel. Since the session reads the row, a minted session needs a real user: use `admin` or `creator` from `tests/e2e/users.ts`, whose rows Playwright's global setup makes before the run and deletes after it, in the tests' own database (the Development section says which).
- A spec's rows are its own: every title starts `E2E <spec>: ` (`E2E tasks: `), and the spec deletes them by that prefix after each test, pass or fail, with the matching helper from `tests/e2e/database.ts` (`deleteTasksTitled`, `deleteProjectsNamed`, `deleteEventsTitled`, `deleteQuickLinksNamed`, `deleteNotesTitled`, `deleteExpensesNamed`; each refuses a prefix that does not start `E2E `). Never delete every `E2E %` row: another spec's rows are not yours. A row checked off leaves the page before its action lands, so a spec that then reads the database waits for the write (`expect.poll`).

## Development

- `npm run dev` serves `http://127.0.0.1:3100` (`next dev -H 127.0.0.1`, so Next does not warn about cross-origin requests from that address). Use 127.0.0.1, never localhost: cookies ignore ports, so a localhost cookie from this app would clobber the website's dev session (its secret differs).
- `npm run e2e` never uses the dev server. Playwright starts its own (`scripts/e2e-server.ts`): `next build` into `.next-e2e` (git-ignored; `tsconfig.json` already includes `.next-e2e/types`, so the build leaves it unchanged; `next-env.d.ts` is put back straight after the build), then `next start -H 127.0.0.1 -p 3101` with `NEXTAUTH_URL` set to it, `reuseExistingServer: false`. On SIGTERM (Playwright's `gracefulShutdown`) or exit it removes `.next-e2e`; it also removes a stale one before building. A production server compiles nothing on demand and hydrates at once, so a spec's first click after `goto` lands; under the dev server it could do nothing and the next `expect` waited out its timeout. The minted cookie follows `baseURL` (`http://127.0.0.1:3101`); a spec compares addresses with `baseURL`, never a written-out port.
- **Two databases.** `.env.local` holds `DATABASE_URL`, the copy Dylan looks at (the dev server's), and `E2E_DATABASE_URL`, the tests' own (a Neon branch of the copy, so it has the same tables and the studio's real rows as of its branching). A run never reads the copy: `e2eDatabaseUrl` (`scripts/e2eDatabase.ts`) returns `E2E_DATABASE_URL` only if the first label of its host (`-pooler` dropped) equals `E2E_ALLOWED_DB_HOST` exactly (a label that only starts with it is refused) and differs from `DATABASE_URL`'s ("The tests' database is the copy. Refusing."). `playwright.config.ts` calls it first and prints `E2E database: <label>` as the run's first line, or the refusal and stops before any build; `scripts/e2e-server.ts` builds and starts the server with `DATABASE_URL` set to it (Next's reading of `.env.local` never replaces a variable already set); the global setup and every spec reach the database only through `tests/e2e/database.ts` (`e2eDatabase`, or `e2eDatabaseAddress` for a script's own client). A spec never reads `process.env.DATABASE_URL`.
- The tests' database is migrated like the copy, with `--e2e` (the Migrations section). Playwright's global setup refuses to start while it has a migration pending, naming the command that applies them. So a task that adds a migration applies it to both.
- One worker, `expect` timeout 10s. With three workers the bursts of queries stalled the remote database copy (a probe's `select 1` took 110s during a run) and saves timed out at random; one at a time, a full run takes about a minute and a half. Do not raise it without five green full runs in a row.
- `npm run check` runs the typecheck, the linter (`npm run lint`, `eslint .`), the unit tests, the kit rule and the guards check. `npm run build` runs the kit rule and the guards check before `next build`, so either one stops a deploy.
- The linter: `eslint.config.mjs`, a flat config carrying `eslint-config-next`'s `next/core-web-vitals` and `next/typescript` through `FlatCompat` (version 15 ships eslintrc-style configs). It ignores build output (`.next*`), `node_modules`, Playwright's reports and `next-env.d.ts` (Next writes it); the two `.cjs` scripts are linted as CommonJS. `next build` also lints now that ESLint is installed, so a lint error stops a deploy. A rule is switched off only by name in the config with a one-line reason; a line's disable carries its reason beside it (`-- reason`), and there are no file-wide disables.
- `npm run build` and the dev server share `.next`, and a build there breaks the running server. Verify a build with `npm run build:check` (`scripts/build-check.ts`): it runs the same build with `NEXT_DIST_DIR=.next-check` (read as `distDir` in `next.config.ts`; git-ignored), then, pass or fail, removes `.next-check` and puts `next-env.d.ts` back as it was, and exits with the build's code. The trap it avoids: `tsconfig.json` includes `.next-check/types` (pre-added, so a build leaves `tsconfig.json` unchanged), and generated types left there import pages by path, so after a route is renamed or deleted `npm run check` would fail with "Cannot find module" in a git-ignored folder. If a run (`build:check` or `npm run e2e`) is killed before it cleans up, `rm -rf .next-check .next-e2e` and `git checkout next-env.d.ts`: the build rewrites that tracked file to reference the build folder's `types/routes.d.ts`, so left behind it points at a removed folder and the typecheck fails. Plain `npm run build` (what Vercel runs) still builds into `.next`.
- **The React in the browser is Next's own copy, with one backported fix. Do not remove it, and build with webpack.** The App Router never uses the `react-dom` in `package.json` (which asks for `^19.2.4`; the lockfile resolves 19.3.1): it bundles the copy in `next/dist/compiled` (19.2.0-canary-0bdb9206-20250818 in Next 15.5.29, the newest Next 15). That copy's `pingSuspendedRoot` drops a ping that arrives inside the render phase while the root is "suspended with delay". It happens when a transition (a server action's refreshed page, `router.refresh()`, a change of search params: anything that keeps the old page up while the new one streams in) meets a lazy node, which every async server component is, and every element React moves to a row of its own once a row passes 3,200 characters; and that node's row lands while React has yielded after first meeting it. The page then keeps its old data until any other update: Home's quick links after Move up, and Mine or Everyone after adding a task, did this in about one full e2e run in three (Home's last row carries the notes' text, so it lands a moment after the page's). No way of calling an action avoids it. React 19.3 records that ping instead; `scripts/reactPingBackport.cjs` is a webpack loader that makes the same one-line change, and the rule in `next.config.ts` sends every copy of the reconciler Next carries through it, in `next dev` and `next build`. `scripts/reactPingBackport.test.ts` (in `npm run check`) runs the defect at its smallest as shipped and through the loader, and asserts that the React Next ships still needs the fix; `tests/e2e/shell.spec.ts` reads the served bundle. After a Next upgrade: a React the loader cannot read fails the build; a React that has the fix turns that test red, and its message lists what to delete (the loader with `refuseTurbopack`, its rule and the `refuseTurbopack` call in `next.config.ts`, its test, `scripts/reactPingMinimal.cjs`, the e2e check, this paragraph). Turbopack ignores `next.config.ts`'s `webpack`, so it would ship the defect: Next 15.5 sets `TURBOPACK` in the environment for `--turbopack` before it loads the config, and `next.config.ts` calls `refuseTurbopack` first, so `next build --turbopack` or `next dev --turbopack` stops with "This app builds with webpack, never Turbopack". A spec must never hide a stuck update with a retry, a longer wait or an extra click.
- Office pages stream in behind `(office)/loading.tsx`, so a Playwright spec that reads the page straight after `goto` (an `evaluate`, a `boundingBox`, `evaluateAll`) must first wait for something on it, such as its h1 (`tests/e2e/kit.spec.ts` has `openKit`). Locator actions and `expect` wait on their own.
- A form with a password field is `method="post"`: pages are server-rendered, so a submit before hydration is the browser's own, and a form without a method sends a GET with the password in the address (history, logs). A native post to a page renders it again, echoing nothing.
- Every answer carries `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff` and `strict-origin-when-cross-origin`, and every page asks not to be indexed.

## The shape of a tool

Every tool (tasks and projects, calendar, expenses, orders, products) has the same four pieces:

1. **Tables and queries.** Tables are declared in `src/db/schema.ts` beside the rest. Reads are plain functions in the tool's own folder under `src/` (for example `src/orders/queries.ts`), called from server components.
2. **Actions.** Every write is a server action in the tool's folder (`actions.ts`): it takes `unknown`, guards, validates with zod, writes, revalidates the paths it changed, and returns an `ActionResult`. It never throws to the client and never returns a raw error message. No client stores, no hand-written CRUD API routes. The shape:

   ```ts
   export async function saveThing(input: unknown): Promise<ActionResult<{ id: string }>> {
     try {
       await requireSectionForAction('projects')
       const data = thingSchema.parse(input)
       // write, revalidatePath(…)
       return ok({ id })
     } catch (error) {
       return failureOf(error)
     }
   }
   ```

   `failureOf` turns a 401 into "You are signed out. Sign in again.", a 403 into "You cannot do that.", a `ZodError` into "Check the marked fields." with `fields` keyed by each issue's first path segment (the first message for it), a root-level issue (an object `refine`) into its own message as `message`, and anything else into "That did not save. Try again.", logging one line on the server (`failureLine`): the error's name, the Postgres code when there is one (on it or a cause) and the SQL text when the error carries it (drizzle's `DrizzleQueryError.query`). Never its message, its `params` or a cause's message: a query error carries what was typed (a private note, a task title, later customer data). Every action, settings' included, uses it; no tool keeps a logger of its own. It first calls `unstable_rethrow`, so `redirect()` and `notFound()` inside the `try` are thrown on, never swallowed. A form shows `message`, and each field's `fields[name]` as its `error`. An address a person types that the app renders as a link is stored only through `safeHttpUrl` (trimmed, `https://` added to a bare `example.com/x`, null for anything but http and https, `javascript:` and `data:` included).
3. **The page.** `src/app/(office)/<tool>/page.tsx`: `requireSection`, read, then `PageHeader` and kit parts. Client components only where something is interactive. A dialog where someone writes (a task, an event, a note, an expense) uses `useCloseGuard` (`src/lib/useCloseGuard.ts`): the owner of the `Dialog` calls `useGuardedClose(onClose)` and hands its `guard` to the form, whose `useCloseGuard({ guard, changed, onClose, onAsk })` turns a close with unsaved changes into "You have unsaved changes." with Discard and Save; nothing changed, it closes at once. Its Cancel calls the hook's `requestClose`. A short confirm (Remove this link?, Delete this expense?) or a one-field dialog (Rename) closes plainly. Client code imports from a `queries.ts` with `import type` only.
4. **The Home card** (where it has one): a `Card` with `href` to the page, holding the same `List` the page renders, with `dense`.

Route handlers exist only for what the outside world calls: the Stripe webhook, the pay link, email capture. A public route must be added to `PUBLIC_PREFIXES` in `src/auth/paths.ts`, or the middleware answers it with 401, and it then checks its own caller.

## The database

- One Neon Postgres, shared with labs (`~/code/labs`). This repo owns the schema; labs mirrors it in its own `src/lib/db/schema.ts`. `src/db/schema.ts` keeps declaring every table, labs' and the old admin's included.
- Never `drizzle-kit` at all (`push` drops tables it does not know; there is no script for it). Changes are additive SQL migration files in `migrations/`, applied deliberately by `npm run migrate`.
- New tables sit beside the old ones under new names. Tables whose shape does not change are used in place (`users`, `notes`, `quick_links`, `expenses` and its two lookups, `email_subscribers`). Labs' tables and `users` are never altered. Old tables are dropped only on Dylan's word.
- Development and previews use a copy, the Neon branch `rebuild`. Never production. The browser tests use a second branch of their own, never the copy (the Development section).
- Production is migrated only at a checkpoint, with Dylan's go, after a Neon snapshot. Never from a feature branch on its own.
- `src/db/index.ts` exports `db`, which is null without `DATABASE_URL` (so the build runs without one); handle null as a failure.
- The rebuild's tables (`projects`, `project_links`, `tasks`, `events`, `settings`, `admin_migrations`) use `timestamp with time zone` for instants and `date` read as strings (`mode: 'string'`) for days; the old tables use `timestamp` without a zone. Their constraint and index names in the SQL are the ones drizzle gives them, so the two declarations read the same.

## Migrations

- A migration is one hand-written SQL file, `migrations/NNNN_words.sql` (four digits, lower-case words joined by underscores; any other name, or two files sharing a number, stops the run). It only creates, with plain `create table` and `create index`, never `if not exists`: the database is shared with labs and the old admin, and a generic name (`projects`, `settings`) may already be taken by a table of another shape, which `if not exists` would skip in silence while the file is still recorded as applied. Plain `create` fails the file and it rolls back. (Only the runner's own `admin_migrations` is `create table if not exists`.) It never alters, drops, renames or writes to a table that exists. A foreign key to `users` or between new tables is fine. Never edit a file once it is applied anywhere: add the next number.
- Declare the same tables in `src/db/schema.ts`, constraint and index names included, and add each new table to `src/db/schema.test.ts`'s list.
- `npm run migrate` is a dry run: it prints the database's host label (the first label of `DATABASE_URL`'s host, `-pooler` dropped; nothing else of the address), then the pending files, and writes nothing. Read the label before anything else. `npm run migrate -- --apply --host <label>` applies each pending file in name order, each in one transaction with its `admin_migrations` row, and stops at the first that fails (that file leaves nothing behind; the files before it stay applied). `--apply` without `--host`, or with any other label (a prefix, another case), is refused before it connects or reads anything (`requireHostForApply`, shared with `add-expenses` and both carry-over scripts). It creates `admin_migrations` itself if missing. A file already recorded is skipped. It always reads `migrations/`: there is no other folder, so nothing outside it ever lands in the ledger.
- `npm run migrate -- --e2e` does the same against the tests' database (`E2E_DATABASE_URL`); everything else is unchanged, `--apply --host <its label>` included.
- Checksums: `admin_migrations.checksum` keeps the sha256 of each file as applied (`checksumOf`). Every run, dry or not, refuses while an applied file on disk differs from its stored checksum, naming the file (`changedMigrations`), and writes nothing: put the file back and add the next number. A row from before checksums has none, which is no change; `--apply` fills it from the file and says so (a dry run says it would), and adds the column to the runner's own table if it is missing.
- What it prints: the label, the files, and a failing file's own Postgres error. Any other error (a connection error can name the full host or the role) prints only as a fixed line and its code (`safeErrorLine` in `scripts/migrations.ts`); `verify-schema` prints the same way.
- One transaction per file needs a session: the runner uses the Neon driver's `Client` over a WebSocket (`begin`, the row, the file as one simple query, `commit`). The HTTP `neon()` client cannot: it runs one statement per query.
- Order of work: write the file and the schema, dry run, apply to the copy, dry run again (nothing pending), the same with `--e2e` for the tests' database, then `npx tsx --conditions=react-server scripts/verify-schema.ts` (the condition loads `server-only` as Next's server does; extend its table list for new tables).
- Production only at a checkpoint, with Dylan's go, after a Neon snapshot, by someone deliberate: point `DATABASE_URL` at production in the shell for that one command (never by editing `.env.local`), dry run, check the label, then `--apply --host <that label>`.

## The public endpoint

`POST /api/email-capture/public/subscribe` is called by the website's welcome-code popup, from the browser, with the website's public key in `X-API-Key`. It is served here, rebuilt with the old admin's contract: address, request, answers, key and allowed origins unchanged (the `email-capture` skill has the table). It is the only route that opts out of the guard (`// public:` on line 1) and the only path besides sign-in in `PUBLIC_PREFIXES`. `isPublicPath` refuses any path with a `.` or `..` segment, plain or encoded, so no public prefix stands for a neighbour.
