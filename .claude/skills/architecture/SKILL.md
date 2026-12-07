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
src/app/login/page.tsx, LoginForm.tsx      sign-in (navigate.ts: the full navigation after it)
src/app/api/auth/[...nextauth]/route.ts    the next-auth handler
src/app/(office)/layout.tsx                signed-in shell: the bar, ToastProvider, <main>
src/app/(office)/page.tsx                  Home
src/app/(office)/error.tsx                 what a failed office page shows (never the error's message)
src/app/(office)/{projects,calendar,orders,products,expenses,settings}/page.tsx
src/app/(office)/kit/page.tsx              every kit part on one page (admin only)
src/middleware.ts                          the sign-in guard
src/auth/roles.ts                          Role, SessionUser, roleOf (pure)
src/auth/credentials.ts                    normalizeEmail, verifyCredentials (bcrypt); re-exports roles.ts
src/auth/sections.ts                       SECTIONS, canSee
src/auth/paths.ts                          public paths, safe callback URLs
src/auth/options.ts                        next-auth options (reads users)
src/auth/access.ts                         getSessionUser, requireSection, requireSectionForAction, refusal (server only)
src/db/index.ts, schema.ts                 the drizzle client; every table in the shared database
src/kit/                                   every visual part (see the kit skill); COPIED.md; demos/
src/shell/nav.ts                           the bar's items by role, which one is current
src/shell/Navigation.tsx, AccountMenu.tsx  the bar and the account menu
scripts/kitRule.ts, verify-kit-rule.ts     the kit rule and its check
scripts/guards.ts, verify-guards.ts        every server action and API route calls requireSectionForAction
next.config.ts                             security headers on every answer; no powered-by
tests/e2e/session.ts, *.spec.ts            Playwright: a minted session, the specs
```

## Sign-in and roles

- next-auth v4, credentials, JWT sessions for 30 days, the shared `users` table and the same `NEXTAUTH_SECRET` as labs. Login checks the email lower-cased and trimmed.
- The token carries the role exactly as stored. Every read goes through `roleOf`: exactly `admin` is `admin`, anything else (labs' `user`, empty, `ADMIN`) is `creator`. A role change takes effect at the next sign-in.
- `canSee(role, section)`: `admin` sees every section; `creator` sees `home`, `projects`, `calendar`. A new section is added to `SECTIONS` in `src/auth/sections.ts` (and to `NAV_ITEMS` in `src/shell/nav.ts` if it belongs in the bar).
- The middleware sends a signed-out page request to `/login?callbackUrl=…` and answers a signed-out `/api/*` with 401. It checks no roles.
- The `(office)` layout only proves someone is signed in. Every page calls `await requireSection('<section>')` itself, first.
- An API route or server action is protected one way only: it calls `await requireSectionForAction('<section>')` first. That throws an `AccessError` (401 signed out, 403 for a role that may not), never redirects. A route handler turns it into its answer with `refusal`: `catch (e) { const refused = refusal(e); if (refused) return refused; throw e }`. Never `requireSection` there: it redirects.
- `scripts/verify-guards.ts` fails `check` and `build` when a file with a `'use server'` directive, or a `route.ts` under `src/app/api/` (but `api/auth/`), does not call `requireSectionForAction(`. A route the outside world calls opts out only with `// public: <reason>` as its first line, and then checks its caller itself.
- `getSessionUser` is wrapped in React's `cache`: the layout and the page share one session read per request.
- `src/auth/roles.ts`, `sections.ts` and `paths.ts` have no next-auth, next, bcrypt or database imports, so client code may import from them. `access.ts`, `options.ts` and `src/db/index.ts` start with `import 'server-only'`; client code and the middleware never import them.
- A sign-in whose user lookup fails (no database, or it throws) logs one fixed line, `Sign-in: the user lookup failed`, and the person sees the usual refusal.
- Users are stored with lower-case emails. Labs matches the stored email exactly, so a user added with capitals could sign in here and not there.
- `tests/e2e/session.ts` mints a session cookie from `.env.local`'s development `NEXTAUTH_SECRET`, for a local host only. The live secret is only in Vercel.

## Development

- `npm run dev` serves `http://127.0.0.1:3100`. Use 127.0.0.1, never localhost: cookies ignore ports, so a localhost cookie from this app would clobber the website's dev session (its secret differs). Playwright uses the same address.
- `npm run check` runs the typecheck, the unit tests, the kit rule and the guards check. `npm run build` runs the kit rule and the guards check before `next build`, so either one stops a deploy.
- Every answer carries `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `nosniff` and `strict-origin-when-cross-origin`, and every page asks not to be indexed.

## The shape of a tool

Every tool (tasks and projects, calendar, expenses, orders, products) has the same four pieces:

1. **Tables and queries.** Tables are declared in `src/db/schema.ts` beside the rest. Reads are plain functions in the tool's own folder under `src/` (for example `src/orders/queries.ts`), called from server components.
2. **Actions.** Every write is a server action in the tool's folder (`actions.ts`): it checks the session and role, validates its input with zod, writes, and revalidates the paths it changed. No client stores, no hand-written CRUD API routes.
3. **The page.** `src/app/(office)/<tool>/page.tsx`: `requireSection`, read, then `PageHeader` and kit parts. Client components only where something is interactive.
4. **The Home card** (where it has one): a `Card` with `href` to the page, holding the same `List` the page renders, with `dense`.

Route handlers exist only for what the outside world calls: the Stripe webhook, the pay link, email capture. A public route must be added to `PUBLIC_PREFIXES` in `src/auth/paths.ts`, or the middleware answers it with 401, and it then checks its own caller.

## The database

- One Neon Postgres, shared with labs (`~/code/labs`). This repo owns the schema; labs mirrors it in its own `src/lib/db/schema.ts`. `src/db/schema.ts` keeps declaring every table, labs' and the old admin's included.
- Never `drizzle-kit push` (it drops tables it does not know). Changes are additive SQL migration files in the repo, applied deliberately. Stage 1 has none: the first stage that adds a table sets the folder up and writes it down here.
- New tables sit beside the old ones under new names. Tables whose shape does not change are used in place (`users`, `notes`, `quick_links`, `expenses` and its two lookups, `email_subscribers`). Labs' tables and `users` are never altered. Old tables are dropped only on Dylan's word.
- Development and previews use a copy, the Neon branch `rebuild`. Never production.
- Production is migrated only at a checkpoint, with Dylan's go, after a Neon snapshot. Never from a feature branch on its own.
- `src/db/index.ts` exports `db`, which is null without `DATABASE_URL` (so the build runs without one); handle null as a failure.

## The public endpoint

`POST /api/email-capture/public/subscribe` is called by the website's welcome-code popup. Its address, request, response, API key and allowed origins must not change. It is not rebuilt yet; the live admin on `main` still serves it. Stage 2 rebuilds it, and must add it to the public paths.
