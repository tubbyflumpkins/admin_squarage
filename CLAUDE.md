# CLAUDE.md

Squarage's admin (`admin.squarage.com`): the office of a three-person furniture studio. Dylan (owner, uses everything), Thomas (co-founder, money and taxes), Mateo (graphics; watches the calendar and his to-dos). Desktop only. Rebuilt from scratch: the design is `docs/superpowers/specs/2026-12-06-admin-rebuild-design.md`, read it before planning a tool.

## Where this is

- This folder, `~/code/admin_rebuild`, is the branch `rebuild`. The live admin is `main`, in `~/code/admin_squarage`. That folder, `~/code/labs` and `~/code/squarage` are read-only.
- Stages: 1 foundation and kit, 2 office tools, 3 orders and schedule, 4 products, 5 Stripe, each in the spec.

## Stack and commands

Next.js 15 App Router, React 19, TypeScript strict, Tailwind v4 (theme in `src/app/globals.css`), drizzle-orm on Neon, next-auth v4 (credentials, JWT), zod, vitest, Playwright. Alias `@/*` is `src/*`.

```bash
npm run dev     # http://127.0.0.1:3100 (never localhost: its cookies clash with the website's)
npm run check   # typecheck, unit tests, the kit rule, the guards check; before every commit
npm run build   # kit rule, guards check, next build
npm run build:check  # the same build into .next-check, safe beside the dev server; verify with this
npm run e2e     # Playwright on a production build (3101)
```

Unit tests (`*.test.ts(x)`) sit beside their file; Playwright specs in `tests/e2e/`.

Builds are webpack, never Turbopack (see the `architecture` skill).

## The kit rule

Every visual part lives in `src/kit`. Code outside it only assembles kit parts and lays them out. It never defines a card, table, field, button or colour of its own.

- Outside `src/kit`, `src/shell/Navigation.tsx` and `src/shell/AccountMenu.tsx`, a `className` holds layout classes only (flex, grid, gap, margin, padding, width, height, position, overflow, z), and the raw `<button>`, `<input>`, `<select>`, `<textarea>`, `<table>`, `<style>` and `dangerouslySetInnerHTML` are not used.
- `scripts/verify-kit-rule.ts` enforces it in `npm run check` and `npm run build`. A light scanner, not a parser: the `kit` skill says what it cannot see, which review must. Fix a violation with a kit part. Never widen the rule or the exempt list.
- A part the kit lacks is added to the kit, with a demo on `/kit` and a test, never built on a page.
- Import each part from its own file (`@/kit/List`); there is no barrel.
- Read the `kit` skill before building a page.

## Database

- One Neon Postgres is shared with labs (`~/code/labs`). This repo owns the schema: `src/db/schema.ts` declares every table, labs' included, and labs mirrors it.
- Never run `drizzle-kit` (`push` drops tables it does not know). Changes are hand-written SQL files in `migrations/` that only create, applied by `npm run migrate` (a dry run; `-- --apply` writes). The `architecture` skill has the rules.
- Development runs against a copy (the Neon branch `rebuild`), never production. Production is migrated only at a checkpoint, with Dylan's go, after a Neon snapshot, never from a feature branch on its own.
- New users are stored with lower-case emails: labs matches the stored email exactly.
- Changes are additive only. Old tables are dropped only on Dylan's word.
- Never edit `.env.local` or print what is in it. Its `NEXTAUTH_SECRET` is for development; the live one is only in Vercel.

## Routes

`/` Home, `/projects`, `/calendar`, `/orders`, `/products`, `/expenses` (the bar); `/settings`, `/account` and `/kit` (the account menu); `/login`. All but `/login` sit under `src/app/(office)`.

- Roles: `admin` sees everything; `creator` sees Home, Projects, Calendar and their own account. Any stored role but exactly `admin` is `creator`. The session reads the user's row on every request.
- Every page calls `requireSection(<its section>)` itself; the layout only proves someone is signed in.
- Every server action and route handler starts with `await requireSectionForAction('<section>')`, at top level or first inside a `try` that keeps the refusal (the `architecture` skill says how). It throws, never redirects; `refusal` turns that into a 401 or 403 answer. An action takes `unknown`, validates with zod and returns `ActionResult` (`src/lib/result.ts`); its catch returns `failureOf(error)` (`src/lib/action.ts`). A typed address rendered as a link goes through `safeHttpUrl` (`src/lib/url.ts`).
- `scripts/verify-guards.ts` checks every server action and every HTTP handler of a `route.*` under `src/app` (but `api/auth/`). It cannot see what an action does after the guard, or whether the section is the right one: review must. Only `// public: <reason>` on line 1 opts out. The middleware answers a signed-out `/api/*` with 401 and checks no roles.
- `POST /api/email-capture/public/subscribe`, the website's popup: public, its contract unchanged.

## Conventions

- Days are `'YYYY-MM-DD'` strings in the studio's time zone (`src/kit/days.ts`). Money is integer cents (`src/kit/money.ts`).
- Every page has exactly one h1, from `PageHeader`.
- Copy a person reads: short sentences, plain words, no em dashes.
- Git: small commits, one change each, as the work goes. Never push unasked.
- No secrets, connection strings, database ids or email addresses in docs or code comments.

## Skills

- `.claude/skills/kit`: every kit part, its props, what the rule script cannot see
- `.claude/skills/architecture`: the file layout, auth, the shape of a tool
- `.claude/skills/tasks`: the to-do list, and how completing a repeat stays atomic
- `.claude/skills/projects`: projects, their page's cards, links, notes
- `.claude/skills/calendar`: events, repeats, due tasks by month and week
- `.claude/skills/home`: Home's cards, quick links, notes
- `.claude/skills/expenses`: expenses, their sign, the import script
- `.claude/skills/settings`: users, roles, passwords, the lead time
- `.claude/skills/email-capture`: the website's public endpoint
- `.claude/skills/carry-over`: old to-dos and events, copied once at the swap
