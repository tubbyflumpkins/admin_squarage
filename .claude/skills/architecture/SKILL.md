---
name: architecture
description: Use when finding your way around the admin, adding a tool or a page, touching sign-in or roles, adding an API route or server action, or changing the database schema
---

# Architecture

What the app is, who uses it and how the work is staged: `docs/superpowers/specs/2026-12-06-admin-rebuild-design.md`. Stage 1's plan: `docs/superpowers/plans/2026-12-06-admin-stage-1-foundation-and-kit.md`.

## File layout

```
src/app/layout.tsx, globals.css            root layout; the theme (labs' @theme block) and fonts
src/app/login/page.tsx, LoginForm.tsx      sign-in
src/app/api/auth/[...nextauth]/route.ts    the next-auth handler
src/app/(office)/layout.tsx                signed-in shell: the bar, ToastProvider, <main>
src/app/(office)/page.tsx                  Home
src/app/(office)/{projects,calendar,orders,products,expenses,settings}/page.tsx
src/app/(office)/kit/page.tsx              every kit part on one page (admin only)
src/middleware.ts                          the sign-in guard
src/auth/credentials.ts                    Role, SessionUser, normalizeEmail, roleOf, verifyCredentials
src/auth/sections.ts                       SECTIONS, canSee
src/auth/paths.ts                          public paths, safe callback URLs
src/auth/options.ts                        next-auth options (reads users)
src/auth/access.ts                         getSessionUser, requireSection (server only)
src/db/index.ts, schema.ts                 the drizzle client; every table in the shared database
src/kit/                                   every visual part (see the kit skill); COPIED.md; demos/
src/shell/nav.ts                           the bar's items by role, which one is current
src/shell/Navigation.tsx, AccountMenu.tsx  the bar and the account menu
scripts/kitRule.ts, verify-kit-rule.ts     the kit rule and its check
tests/e2e/session.ts, *.spec.ts            Playwright: a minted session, the specs
```

## Sign-in and roles

- next-auth v4, credentials, JWT sessions for 30 days, the shared `users` table and the same `NEXTAUTH_SECRET` as labs. Login checks the email lower-cased and trimmed.
- The token carries the role exactly as stored. Every read goes through `roleOf`: exactly `admin` is `admin`, anything else (labs' `user`, empty, `ADMIN`) is `creator`. A role change takes effect at the next sign-in.
- `canSee(role, section)`: `admin` sees every section; `creator` sees `home`, `projects`, `calendar`. A new section is added to `SECTIONS` in `src/auth/sections.ts` (and to `NAV_ITEMS` in `src/shell/nav.ts` if it belongs in the bar).
- The middleware sends a signed-out page request to `/login?callbackUrl=…` and answers a signed-out `/api/*` with 401. It checks no roles.
- The `(office)` layout only proves someone is signed in. Every page calls `await requireSection('<section>')` itself, first.
- An API route or server action must check the role itself, with `getSessionUser()` and `canSee`, and answer a refusal. Never `requireSection` there: it redirects.
- `src/auth/sections.ts`, `credentials.ts` and `paths.ts` have no next-auth, next or database imports, so client code may import from them (from `credentials.ts`, types only: it carries bcrypt). Client code never imports `access.ts` or `options.ts`.
- `tests/e2e/session.ts` mints a session cookie from `.env.local`'s development `NEXTAUTH_SECRET`, for localhost only. The live secret is only in Vercel.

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
- `src/db/index.ts` exports `db`, which is null without `DATABASE_URL` (so the build runs without one); handle null as a failure.

## The public endpoint

`POST /api/email-capture/public/subscribe` is called by the website's welcome-code popup. Its address, request, response, API key and allowed origins must not change. It is not rebuilt yet; the live admin on `main` still serves it. Stage 2 rebuilds it, and must add it to the public paths.
