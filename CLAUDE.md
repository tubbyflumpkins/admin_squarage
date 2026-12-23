# CLAUDE.md

Squarage's admin (`admin.squarage.com`): the office of a three-person furniture studio. Dylan (owner, uses everything), Thomas (co-founder, money and taxes), Mateo (graphics; watches the calendar and his to-dos). Desktop only. Rebuilt from scratch: the design is `docs/superpowers/specs/2026-12-06-admin-rebuild-design.md`, read it before planning a tool.

## Where this is

- **Since the swap (2026-12-15) this repo's code is the live admin**: `main` is the merge of `rebuild`, and a push to `main` deploys Production, so nothing goes to `main` without Dylan's word. The old admin is the branch `deprecated` (tags `admin-v1`, `admin-v1-2026-12-15`). The website's backend (product feed, checkout, Stripe, shipping, the customer's emails) went live on `main` on 2026-12-22, and work happens on `staging`. Since 2026-12-23 this folder is `~/code/admin_squarage`, a clone of its own whose `.env.local` names the development copy of the database. The old code is `~/code/admin_deprecated`, and its `.env.local` names production: run nothing there. That folder, `~/code/labs` and `~/code/squarage` are read-only. What the swap still owes is in `docs/swap-checklist.md`; the website's go-live is `docs/go-live-checklist.md`.
- Stages: 1 foundation and kit, 2 office tools, 3 orders and schedule, 4 products, 5 Stripe, each in the spec.

## Stack and commands

Next.js 15 App Router, React 19, TypeScript strict, Tailwind v4 (theme in `src/app/globals.css`), drizzle-orm on Neon, next-auth v4 (credentials, JWT), zod, vitest, Playwright. Alias `@/*` is `src/*`.

```bash
npm run dev     # http://127.0.0.1:3100 (never localhost: its cookies clash with the website's)
npm run check   # typecheck, lint, unit tests, kit rule, guards check, secret scan; before every commit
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
- Never run `drizzle-kit` (`push` drops tables it does not know). Changes are hand-written SQL files in `migrations/` that create (and may add a nullable column to a rebuild-made table), applied by `npm run migrate` (a dry run; `-- --apply --host <label>` writes). The `architecture` skill has the rules.
- Development runs against a copy (the Neon branch `rebuild`), never production. Production is migrated only at a checkpoint, with Dylan's go, after a Neon snapshot, never from a feature branch on its own.
- New users are stored with lower-case emails: labs matches the stored email exactly.
- Changes are additive only. Old tables are dropped only on Dylan's word.
- Never edit `.env.local` or print what is in it. Its `NEXTAUTH_SECRET` is for development; the live one is only in Vercel.

## Routes and access

The routes, roles, guards and the shape of an action are in the `architecture` skill. In short: every page starts with `await requireSection('<section>')`, every server action and route handler with `await requireSectionForAction('<section>')` (checked by `scripts/verify-guards.ts`), an action takes `unknown`, validates with zod and returns `ActionResult` through `failureOf`, and a component calls it through `useAction` (`src/lib/useAction.ts`).

## Conventions

- Days are `'YYYY-MM-DD'` strings in the studio's time zone (`src/kit/days.ts`). Money is integer cents (`src/kit/money.ts`).
- Every page has exactly one h1, from `PageHeader`.
- Copy a person reads: short sentences, plain words, no em dashes.
- A shipping label spends money: it is bought only through `src/shipping/buy.ts` (a `buying` row first, a marked purchase, a row released only on Shippo's plain word), never from a page. See the `shipping` skill.
- All mail leaves through one function, `sendMail` in `src/mail/send.ts` (nothing else imports `resend`). Outside production it mails only the one address in `MAIL_ALLOWED_TO`, and nobody if that is unset. See the `emails` skill.
- Git: small commits, one change each, as the work goes. Never push unasked.
- No secrets, connection strings, database ids or email addresses in docs or code comments.

## Skills

- `.claude/skills/kit`: every kit part, its props, what the rule cannot see
- `.claude/skills/architecture`: the file layout, auth, the shape of a tool
- `.claude/skills/tasks`: the to-do list, atomic repeats
- `.claude/skills/projects`: projects, their page's cards, links, notes
- `.claude/skills/calendar`: events, repeats, month and week
- `.claude/skills/home`: Home's cards, quick links, notes
- `.claude/skills/expenses`: expenses, their sign, the import script
- `.claude/skills/orders`: orders, their lines and money, the Schedule, Numbers, the project an order owns
- `.claude/skills/products`: the catalog, collections, a product's page, handles, its labs design, the website's product feed and photo addresses
- `.claude/skills/storefront`: the website's checkout: the start and shipping calls, the checkouts row, shipping offers, the flat test rate
- `.claude/skills/payments`: Stripe: the flow, an order's payment states, the traps, local and preview testing, the going-live runbook (test keys only until Dylan says)
- `.claude/skills/settings`: users, roles, passwords, the lead time, who build tasks go to
- `.claude/skills/shipping`: shipping an order: labels through Shippo, the buy rule (never twice, never lost), the Shipping card and page, shipment states
- `.claude/skills/emails`: the customer's emails, the one guarded sender, the Emails tab
- `.claude/skills/email-capture`: the website's public endpoint
- `.claude/skills/carry-over`: old to-dos, events and sales, copied at the swap (done 2026-12-15)
