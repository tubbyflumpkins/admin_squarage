# New Admin, Stage 1: Foundation and Kit — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the old admin's code on the `rebuild` branch with a new skeleton: login against the shared `users` table, the navigation shell with six stub pages, and the kit of parts every later tool is assembled from, shown on a `/kit` page.

**Architecture:** Next.js App Router with server components for reads and server actions for writes (none yet). All visual parts live in `src/kit`; code outside it only lays kit parts out, and a script enforces that. Auth is NextAuth v4 credentials with JWT sessions, identical to labs, so one login serves both sites.

**Tech Stack:** Next.js ^15.5.12, React ^19.2.4, TypeScript strict, Tailwind CSS ^4 (CSS-first `@theme`, no config file), drizzle-orm ^0.44.7, @neondatabase/serverless ^1.0.2, next-auth ^4.24.13, bcryptjs ^3, zod, date-fns. Tests: vitest + @testing-library/react (jsdom) for units, @playwright/test for flows.

**Spec:** `docs/superpowers/specs/2026-12-06-admin-rebuild-design.md` (read it first; this plan covers its stage 1 only). Stages 2 to 5 get their own plans after each checkpoint with Dylan.

## Global Constraints

- Work only in `~/code/admin_rebuild` (branch `rebuild`). Never touch `~/code/admin_squarage` (the live admin, on `main`), `~/code/labs` or `~/code/squarage` except to read or copy files out of them.
- Never run `drizzle-kit push`, and do not add a script for it: it deletes tables it does not know. Stage 1 makes no database changes at all; the only query is a `SELECT` on `users` at login.
- `DATABASE_URL` in `.env.local` points at a copy of the database (a Neon branch), never production. Do not create or edit `.env.local`; the orchestrator provides it. Tasks 1 to 5 and 8 need no database.
- `src/db/schema.ts` keeps declaring every table in the database, labs' included.
- Code outside `src/kit` never defines a card, table, field, button or colour: it uses kit parts and layout classes only (Task 8 enforces it; follow it from Task 6 on).
- The look is labs': page `bg-cream` (`#fffaf4`), white cards with `rounded-2xl`, `border-gray-200`, soft shadow, plain type, `squarage-green` (`#4A9B4E`) only as an accent. No green page background, no black rules, no boxed labels.
- Desktop only. No phone layout, no PWA, no service worker.
- Dev server port is 3100 (`next dev -p 3100`); 3000 belongs to the website.
- Days are plain `'YYYY-MM-DD'` strings, never `Date` objects, wherever a date has no time. Money is integer cents.
- Commit after every task with only that task's files. End commit messages with `Co-Authored-By: Claude <model name> <noreply@anthropic.com>`. Do not push.
- Path alias `@/*` → `src/*`. Unit tests sit beside their file as `*.test.ts(x)`; Playwright specs in `tests/e2e/`.

## Review Focus

Each line is pinned by a test in the task named.

1. An email typed with capitals or stray spaces at login still signs in (Task 6).
2. A `callbackUrl` that points at another site lands on `/`, never off-site (Task 6).
3. At 9pm in Los Angeles the server's clock (UTC) is already tomorrow; "Today" must be the studio's day (Task 3).
4. Money typed with commas, a dollar sign or one decimal is parsed to exact cents, never off by one (Task 3).
5. A user whose `role` is an old value such as `user` gets the least access, not a crash and not admin (Task 6).

## File Structure

```
src/app/layout.tsx, globals.css            root layout, theme, fonts
src/app/login/page.tsx                     sign-in form
src/app/api/auth/[...nextauth]/route.ts    NextAuth handler
src/app/(office)/layout.tsx                signed-in shell
src/app/(office)/page.tsx                  Home stub
src/app/(office)/{projects,calendar,orders,products,expenses,settings}/page.tsx   stubs
src/app/(office)/kit/page.tsx              the kit reference
src/middleware.ts                          sign-in guard
src/auth/{credentials,options,access,paths}.ts
src/db/{index,schema}.ts
src/kit/*.tsx, pill.ts, format.ts, COPIED.md, demos/*.tsx
src/shell/{nav.ts,Navigation.tsx,AccountMenu.tsx}
scripts/kitRule.ts, scripts/verify-kit-rule.ts
tests/e2e/{session.ts,*.spec.ts}
```

Kit parts are imported from their own file (`@/kit/Card`), with no barrel file, so parallel tasks never edit a shared file.

## Task order

0 (orchestrator) → 1 → 2 → then 3, 4 and 5 in parallel → 6 → 7 → 8 → 9 (orchestrator).

---

### Task 0 (orchestrator, with Dylan): the database copy and the environment

Not for a subagent. Can run while Tasks 1 to 5 are built.

- [ ] Dylan signs in to Neon once: `npx neonctl@latest auth`. Then create a branch named `rebuild` of the project behind admin's `DATABASE_URL` and read its pooled connection string.
- [ ] Write `~/code/admin_rebuild/.env.local` with `DATABASE_URL` (the copy), `NEXTAUTH_SECRET` (the same value as `~/code/admin_squarage/.env.local`), `NEXTAUTH_URL=http://localhost:3100`.
- [ ] Verify: a read-only `select count(*) from users` against the copy returns 4.

### Task 1: Clean slate and skeleton

**Files:**
- Delete: everything tracked except `docs/`, `.gitignore`, `public/images/favicon.png`, `public/images/logo_main.png`
- Move: `lib/db/schema.ts` → `src/db/schema.ts` (before deleting `lib/`)
- Create: `package.json`, `tsconfig.json`, `next.config.ts`, `postcss.config.mjs`, `vitest.config.ts`, `vitest.setup.ts`, `playwright.config.ts`, `src/app/layout.tsx`, `src/app/globals.css`, `src/app/page.tsx` (temporary), `public/fonts/neue-haas-grotesk/*.woff2`, `src/db/schema.test.ts`

**Interfaces:**
- Produces: npm scripts `dev` (`next dev -p 3100`), `build`, `start`, `typecheck` (`tsc --noEmit`), `test` (`vitest run`), `e2e` (`playwright test`); the Tailwind theme tokens `cream`, `squarage-green`, `squarage-orange`, `squarage-red`, `squarage-black`, `squarage-yellow`, `squarage-blue`, `font-sans`, and the animations `animate-fadeIn`, `animate-popIn`; every table export of `src/db/schema.ts`.

- [ ] **Step 1: Move the schema, then delete the old code.** `git mv lib/db/schema.ts src/db/schema.ts`, then `git rm -r` the rest (old `app/`, `components/`, `lib/`, `hooks/`, `scripts/`, `drizzle/`, `e2e/`, `Style/`, `data/`, `types/`, `public/fonts`, `public/manifest.json`, `public/sw-mobile.js`, every root `.md`, `.js`, `.mjs`, `.html`, `.zip`, `tailwind.config.ts`, `drizzle.config.ts`, `vercel.json`, old configs). The schema imports `CollectionColor` from `../salesTypes`: inline that type into the schema file so it has no import outside `drizzle-orm`.
- [ ] **Step 2: Write the failing test** `src/db/schema.test.ts`:

```ts
import * as schema from './schema'
import { getTableName, is } from 'drizzle-orm'
import { PgTable } from 'drizzle-orm/pg-core'

test('the schema still declares every table in the shared database', () => {
  const names = Object.values(schema).filter((v) => is(v, PgTable)).map((t) => getTableName(t as PgTable)).sort()
  expect(names).toEqual([
    'calendar_events', 'calendar_types', 'categories', 'collections', 'email_campaigns', 'email_queue',
    'email_sends', 'email_subscribers', 'email_templates', 'event_reminders', 'expense_categories',
    'expense_paid_by', 'expenses', 'labs_designs', 'labs_nests', 'labs_settings', 'labs_toolpath_gcode',
    'labs_toolpaths', 'notes', 'owners', 'products', 'quick_links', 'role_permissions', 'sale_channels',
    'sale_subtasks', 'sales', 'shared_designs', 'subtasks', 'todos', 'users',
  ])
})
```

- [ ] **Step 3: Create the skeleton.** `package.json` with the Tech Stack versions and the scripts above (plus dev deps `@tailwindcss/postcss`, `vitest`, `@vitejs/plugin-react`, `jsdom`, `@testing-library/react`, `@testing-library/user-event`, `@testing-library/jest-dom`, `@playwright/test`, `tsx`, `dotenv`). `globals.css`: `@import "tailwindcss";`, labs' whole `@theme` block and its `fadeIn` / `popIn` / `slideInRight` keyframes copied from `~/code/labs/src/app/globals.css` lines 1 to 39, and labs' `neue-haas-grotesk` `@font-face` rules with only the `.woff2` source kept; copy the `.woff2` files from `~/code/labs/public/fonts/neue-haas-grotesk/`. `body` gets `bg-cream text-squarage-black font-sans antialiased`. Root layout: `<html lang="en">`, title `Squarage Admin`, icon `/images/favicon.png`. `src/app/page.tsx` renders the words "Squarage Admin" (Task 7 replaces it). `vitest.config.ts`: jsdom, globals on, the `@` alias, `vitest.setup.ts` importing `@testing-library/jest-dom/vitest`, `include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts']`. `playwright.config.ts`: `testDir: 'tests/e2e'`, `baseURL: 'http://localhost:3100'`, `webServer` running `npm run dev` with `reuseExistingServer: true`.
- [ ] **Step 4: Verify.** Run `npm install && npm run typecheck && npm run test && npm run build`. Expected: all pass; the schema test passes; the build lists the `/` route.
- [ ] **Step 5: Commit** (`Start over: new skeleton, the shared schema kept`).

### Task 2: Kit, the display parts

**Files:**
- Create: `src/kit/pill.ts` (copied verbatim from `~/code/labs/src/components/shared/pill.ts`), `src/kit/SectionLabel.tsx` (copied verbatim from labs' `shared/SectionLabel.tsx`), `src/kit/format.ts`, `src/kit/Text.tsx`, `Button.tsx`, `Card.tsx`, `PageHeader.tsx`, `Pill.tsx`, `PersonChip.tsx`, `Stat.tsx`, `EmptyState.tsx`, `src/kit/COPIED.md`, `src/kit/demos/DisplayDemo.tsx`
- Test: `src/kit/format.test.ts`, `src/kit/display.test.tsx`

**Interfaces (produces):**

```ts
// format.ts
export function initials(name: string): string
// Text.tsx — the only way code outside the kit styles words
export default function Text(props: { as?: 'p' | 'span' | 'h2' | 'h3'; size?: 'sm' | 'md' | 'lg'; tone?: 'default' | 'muted' | 'danger' | 'green'; weight?: 'regular' | 'medium' | 'bold'; children: ReactNode }): JSX.Element
// Button.tsx — wears primaryPill / secondaryPill / dangerPill from pill.ts; with href it is a next/link
export default function Button(props: { variant?: 'primary' | 'secondary' | 'danger'; type?: 'button' | 'submit'; href?: string; disabled?: boolean; onClick?: () => void; children: ReactNode }): JSX.Element
// Card.tsx — no className prop; the parent places it
export default function Card(props: { title?: string; href?: string; action?: ReactNode; children: ReactNode }): JSX.Element
export default function PageHeader(props: { title: string; actions?: ReactNode; children?: ReactNode }): JSX.Element
export default function Pill(props: { tone?: 'neutral' | 'green' | 'orange' | 'red' | 'blue'; children: ReactNode }): JSX.Element
export default function PersonChip(props: { name: string | null }): JSX.Element   // null shows "Nobody"
export default function Stat(props: { label: string; value: string; note?: string }): JSX.Element
export default function EmptyState(props: { title: string; hint?: string; action?: ReactNode }): JSX.Element
// demos/DisplayDemo.tsx
export default function DisplayDemo(): JSX.Element   // every part above in every variant, laid out with kit parts
```

Pinned values: Card is `rounded-2xl border border-gray-200 bg-white shadow-[0_1px_2px_rgba(51,51,51,0.04)]` with `px-5 py-4`; its title is `text-[17px] font-medium`, and with `href` the title is a link to the tool's full page. PageHeader's title is an `<h1>` at `text-[28px] font-bold`. Text sizes: sm 13px, md 15px, lg 17px; muted is `text-squarage-black/60`. `COPIED.md` lists each file copied from labs, its labs path, the date, and "verbatim" or what was changed.

- [ ] **Step 1: Write the failing tests.**

```ts
// format.test.ts
test.each([['Thomas Reed', 'TR'], ['mateo', 'M'], ['  Dylan   James Selden ', 'DS'], ['', '?'], ['   ', '?']])('initials(%j) = %s', (name, out) => expect(initials(name)).toBe(out))
```

```tsx
// display.test.tsx
test('Card with href links its title to the full page', () => { render(<Card title="To-do" href="/projects">x</Card>); expect(screen.getByRole('link', { name: 'To-do' })).toHaveAttribute('href', '/projects') })
test('Button with href is a link, without it a button', () => { render(<><Button href="/a">Go</Button><Button>Save</Button></>); expect(screen.getByRole('link', { name: 'Go' })).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('type', 'button') })
test('PersonChip shows Nobody for no owner', () => { render(<PersonChip name={null} />); expect(screen.getByText('Nobody')).toBeInTheDocument() })
test('PageHeader has the one h1', () => { render(<PageHeader title="Orders" />); expect(screen.getByRole('heading', { level: 1, name: 'Orders' })).toBeInTheDocument() })
```

- [ ] **Step 2:** Run `npm run test`. Expected: FAIL, modules not found.
- [ ] **Step 3:** Implement the files to the interfaces and pinned values. PersonChip shows a round initials badge and the first name.
- [ ] **Step 4:** Run `npm run test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** (`Kit: text, button, card, page header, pill, person, stat, empty state`).

### Task 3: Kit, the inputs

**Files:**
- Create: `src/kit/money.ts`, `src/kit/days.ts`, `src/kit/TextField.tsx`, `MoneyField.tsx`, `DateField.tsx`, `Select.tsx`, `Segmented.tsx` (copied verbatim from labs' `shared/Segmented.tsx`), `Toggle.tsx`, `CheckCircle.tsx`, `src/kit/demos/InputsDemo.tsx`
- Modify: `src/kit/COPIED.md`
- Test: `src/kit/money.test.ts`, `src/kit/days.test.ts`, `src/kit/inputs.test.tsx`

**Interfaces (consumes `focusRing` from `pill.ts`; produces):**

```ts
// money.ts
export function parseMoney(text: string): number | null            // cents; null when empty or not an amount
export function formatMoney(cents: number, opts?: { cents?: 'auto' | 'always' }): string
// days.ts — a Day is 'YYYY-MM-DD'
export type Day = string
export const STUDIO_TIME_ZONE = 'America/Los_Angeles'
export function todayInStudio(now?: Date): Day
export function formatDay(day: Day, today: Day): string
// fields: every field draws its own visible label above the control and its error below
export default function TextField(props: { label: string; value: string; onChange: (text: string) => void; type?: 'text' | 'email' | 'password'; name?: string; placeholder?: string; required?: boolean; multiline?: boolean; hideLabel?: boolean; autoFocus?: boolean; error?: string }): JSX.Element
export default function MoneyField(props: { label: string; cents: number | null; onChange: (cents: number | null) => void; error?: string }): JSX.Element
export default function DateField(props: { label: string; value: Day | null; onChange: (value: Day | null) => void; error?: string }): JSX.Element
export default function Select<T extends string>(props: { label: string; value: T | null; options: readonly { value: T; label: string }[]; onChange: (value: T | null) => void; placeholder?: string; error?: string }): JSX.Element
export default function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label: string }): JSX.Element
export default function CheckCircle(props: { checked: boolean; onChange: (checked: boolean) => void; label: string; disabled?: boolean }): JSX.Element
export default function InputsDemo(): JSX.Element
```

Decisions: the input look is labs' TextField class string (`h-[38px] rounded-xl px-3 text-[15px] w-full border border-gray-300 bg-white font-medium … focus:border-squarage-green focus:ring-2 focus:ring-squarage-green/20`), but the behaviour is a plain controlled input with no debounce: record TextField in `COPIED.md` as "look copied, behaviour our own". `DateField` is a native `<input type="date">`, `Select` a native `<select>` whose placeholder is an empty option, both in that look. `Toggle` is labs' Toggle changed to a `<button role="switch">` with a `rounded-full` track and thumb (record as changed). `CheckCircle` is a round `<button role="checkbox">`, 20px, green with a white tick when checked; `label` is its accessible name. `parseMoney` works on the digits as text, never through a float. `MoneyField` shows `formatMoney` when not focused and hands on `parseMoney` on blur and Enter; an unparseable entry shows the error "Enter an amount" and does not call `onChange`.

- [ ] **Step 1: Write the failing tests.**

```ts
// money.test.ts
test.each([['1,850', 185000], ['$692.16', 69216], ['12.5', 1250], ['19.99', 1999], ['0.07', 7], ['1,234,567.89', 123456789], [' 450 ', 45000], ['0', 0]])('parseMoney(%j) = %i', (t, c) => expect(parseMoney(t)).toBe(c))
test.each(['', '  ', 'abc', '-5', '1.999', '12.3.4', '$'])('parseMoney(%j) is null', (t) => expect(parseMoney(t)).toBeNull())
test('formatMoney', () => { expect(formatMoney(185000)).toBe('$1,850'); expect(formatMoney(69216)).toBe('$692.16'); expect(formatMoney(0)).toBe('$0'); expect(formatMoney(185000, { cents: 'always' })).toBe('$1,850.00'); expect(formatMoney(-45000)).toBe('-$450') })
```

```ts
// days.test.ts
test('today is the studio day, not the server day', () => { expect(todayInStudio(new Date('2026-12-07T05:30:00Z'))).toBe('2026-12-06'); expect(todayInStudio(new Date('2026-12-07T08:30:00Z'))).toBe('2026-12-07'); expect(todayInStudio(new Date('2026-07-01T06:59:00Z'))).toBe('2026-06-30') })
test('formatDay', () => { const t = '2026-12-06'; expect(formatDay('2026-12-06', t)).toBe('Today'); expect(formatDay('2026-12-07', t)).toBe('Tomorrow'); expect(formatDay('2026-12-13', t)).toBe('Dec 13'); expect(formatDay('2026-10-31', t)).toBe('Oct 31'); expect(formatDay('2027-01-15', t)).toBe('Jan 15, 2027') })
```

```tsx
// inputs.test.tsx
test('TextField is found by its label and shows its error', () => { render(<TextField label="Email" value="" onChange={() => {}} error="Required" />); expect(screen.getByLabelText('Email')).toBeInTheDocument(); expect(screen.getByText('Required')).toBeInTheDocument() })
test('MoneyField hands on exact cents on blur', async () => { const onChange = vi.fn(); render(<MoneyField label="Price" cents={null} onChange={onChange} />); await userEvent.type(screen.getByLabelText('Price'), '1,850.50'); await userEvent.tab(); expect(onChange).toHaveBeenLastCalledWith(185050) })
test('MoneyField refuses what is not an amount', async () => { const onChange = vi.fn(); render(<MoneyField label="Price" cents={null} onChange={onChange} />); await userEvent.type(screen.getByLabelText('Price'), 'abc'); await userEvent.tab(); expect(onChange).not.toHaveBeenCalled(); expect(screen.getByText('Enter an amount')).toBeInTheDocument() })
test('Select hands on null for the empty choice', async () => { const onChange = vi.fn(); render(<Select label="Owner" value="a" options={[{ value: 'a', label: 'A' }]} placeholder="Nobody" onChange={onChange} />); await userEvent.selectOptions(screen.getByLabelText('Owner'), ''); expect(onChange).toHaveBeenCalledWith(null) })
test('Toggle and CheckCircle work from the keyboard', async () => { const a = vi.fn(), b = vi.fn(); render(<><Toggle checked={false} onChange={a} label="On the website" /><CheckCircle checked={false} onChange={b} label="Print price cards" /></>); await userEvent.tab(); await userEvent.keyboard(' '); expect(a).toHaveBeenCalledWith(true); await userEvent.tab(); await userEvent.keyboard(' '); expect(b).toHaveBeenCalledWith(true) })
```

- [ ] **Step 2:** Run `npm run test`. Expected: FAIL, modules not found.
- [ ] **Step 3:** Implement to the interfaces and decisions. `todayInStudio` uses `Intl.DateTimeFormat` with `STUDIO_TIME_ZONE`.
- [ ] **Step 4:** Run `npm run test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** (`Kit: fields, money and day helpers, toggle, check`).

### Task 4: Kit, the overlays

**Files:**
- Create: `src/kit/Dialog.tsx` (labs' `shared/Modal.tsx`), `src/kit/Popover.tsx` (copied verbatim from labs' `shared/Popover.tsx`), `src/kit/Menu.tsx`, `src/kit/Tabs.tsx`, `src/kit/Toast.tsx`, `src/kit/demos/OverlaysDemo.tsx`
- Modify: `src/kit/COPIED.md`
- Test: `src/kit/overlays.test.tsx`

**Interfaces (produces):**

```ts
// Dialog.tsx — labs' Modal, same props, plus role="dialog" aria-modal on the frame, and two layout helpers
export default function Dialog(props: { open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; width?: string; height?: string; hideClose?: boolean }): JSX.Element | null
export function DialogBody(props: { children: ReactNode }): JSX.Element      // px-7 pb-2, stacked fields with gap-4
export function DialogActions(props: { children: ReactNode }): JSX.Element   // px-7 pt-4 pb-6, buttons right-aligned
// Menu.tsx — on Popover
export default function Menu(props: { trigger: ReactNode; label: string; align?: 'left' | 'right'; items: readonly { label: string; href?: string; onSelect?: () => void; tone?: 'danger' }[] }): JSX.Element
// Tabs.tsx — the tab is in the address, so a server page can read it
export default function Tabs(props: { label: string; tabs: readonly { label: string; href: string }[]; current: string }): JSX.Element
// Toast.tsx
export function ToastProvider(props: { children: ReactNode }): JSX.Element
export function useToast(): { show: (message: string, tone?: 'ok' | 'error') => void }
export default function OverlaysDemo(): JSX.Element
```

Decisions: `Dialog` drops labs' `backdrop` and `align` props (admin has no live scene behind a dialog); record it in `COPIED.md` as changed. `Menu` closes on select and on Escape; its items are `role="menuitem"`. `Tabs` marks the current tab with `aria-current="page"`. A toast is a pill at the bottom centre that leaves after 4 seconds; errors are `role="alert"`.

- [ ] **Step 1: Write the failing tests.**

```tsx
test('Escape closes only the newest dialog', async () => { const a = vi.fn(), b = vi.fn(); render(<><Dialog open onClose={a} title="One">x</Dialog><Dialog open onClose={b} title="Two">y</Dialog></>); await userEvent.keyboard('{Escape}'); expect(b).toHaveBeenCalledTimes(1); expect(a).not.toHaveBeenCalled() })
test('a click on the backdrop closes, a click inside does not', async () => { const onClose = vi.fn(); render(<Dialog open onClose={onClose} title="Add task"><p>body</p></Dialog>); await userEvent.click(screen.getByText('body')); expect(onClose).not.toHaveBeenCalled(); await userEvent.click(screen.getByRole('dialog').parentElement!); expect(onClose).toHaveBeenCalledTimes(1) })
test('a closed dialog renders nothing', () => { render(<Dialog open={false} onClose={() => {}} title="Hidden">x</Dialog>); expect(screen.queryByRole('dialog')).toBeNull() })
test('Menu opens, runs the item and closes', async () => { const onSelect = vi.fn(); render(<Menu label="Account" trigger={<span>Dylan</span>} items={[{ label: 'Sign out', onSelect }]} />); await userEvent.click(screen.getByRole('button', { name: 'Account' })); await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out' })); expect(onSelect).toHaveBeenCalled(); expect(screen.queryByRole('menuitem')).toBeNull() })
test('Tabs marks the current tab', () => { render(<Tabs label="Orders" current="/orders/schedule" tabs={[{ label: 'List', href: '/orders' }, { label: 'Schedule', href: '/orders/schedule' }]} />); expect(screen.getByRole('link', { name: 'Schedule' })).toHaveAttribute('aria-current', 'page'); expect(screen.getByRole('link', { name: 'List' })).not.toHaveAttribute('aria-current') })
test('a toast shows and leaves after 4 seconds', () => { vi.useFakeTimers(); function T() { const { show } = useToast(); return <button onClick={() => show('Saved')}>go</button> } render(<ToastProvider><T /></ToastProvider>); fireEvent.click(screen.getByText('go')); expect(screen.getByText('Saved')).toBeInTheDocument(); act(() => { vi.advanceTimersByTime(4100) }); expect(screen.queryByText('Saved')).toBeNull(); vi.useRealTimers() })
```

- [ ] **Step 2:** Run `npm run test`. Expected: FAIL.
- [ ] **Step 3:** Implement. `Menu` wraps its trigger in a `<button aria-label={label}>`.
- [ ] **Step 4:** Run `npm run test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** (`Kit: dialog, popover, menu, tabs, toast`).

### Task 5: Kit, the List

**Files:**
- Create: `src/kit/List.tsx`, `src/kit/demos/ListDemo.tsx`
- Test: `src/kit/List.test.tsx`

**Interfaces (produces):**

```ts
export interface ListColumn<Row> { key: string; header?: string; width?: string /* a grid track: '1fr', '120px'; default '1fr' for the first column, 'max-content' after */; align?: 'left' | 'right'; render: (row: Row) => ReactNode }
export interface ListGroup<Row> { key: string; label: string; rows: readonly Row[]; tone?: 'danger' }
export interface ListProps<Row> {
  columns: readonly ListColumn<Row>[]
  rows?: readonly Row[]                 // a flat list…
  groups?: readonly ListGroup<Row>[]    // …or a grouped one; a group with no rows is not drawn
  rowKey: (row: Row) => string
  rowHref?: (row: Row) => string        // the row opens this page
  leading?: (row: Row) => ReactNode     // a fixed 28px slot before the columns (the check circle)
  showHeader?: boolean                  // default false
  dense?: boolean                       // the Home card size
  empty: { title: string; hint?: string }
  footer?: ReactNode                    // e.g. a "Done (14)" link
}
export function listTemplate(columns: readonly { width?: string }[], hasLeading: boolean): string
export default function List<Row>(props: ListProps<Row>): JSX.Element
export default function ListDemo(): JSX.Element   // in ListDemo.tsx: flat, grouped, with header, dense, empty, and a 200-character title
```

Decisions: `List` has no `'use client'` and no hooks, so a server page can pass it `render` functions; anything interactive inside a row is a client component the tool passes through `leading` or `render`. The header and every row of every group use the one `grid-template-columns` from `listTemplate`, which is what keeps the columns aligned (the old admin's grids were not). Rows are separated by `border-gray-100` hairlines, 44px tall (36px dense); group labels are `text-[13px] font-medium text-squarage-black/60`, red for `tone: 'danger'`. With `rowHref` the row is navigable without putting the `leading` control inside a link. Cells are `min-w-0` and truncate. `listTemplate` writes a `1fr` track as `minmax(0,1fr)` so a long cell cannot widen it. If jsdom does not keep `grid-template-columns` on `style`, carry the template in a `--list-cols` custom property on the same elements and compare that in the test instead.

- [ ] **Step 1: Write the failing tests.**

```tsx
type R = { id: string; title: string; due: string }
const cols: ListColumn<R>[] = [{ key: 'title', render: (r) => r.title }, { key: 'due', header: 'Due', width: '90px', align: 'right', render: (r) => r.due }]
const a = { id: '1', title: 'File sales tax', due: 'Oct 31' }, b = { id: '2', title: 'Print price cards', due: 'Dec 13' }
test('listTemplate', () => { expect(listTemplate(cols, true)).toBe('28px minmax(0,1fr) 90px'); expect(listTemplate([{}, {}], false)).toBe('minmax(0,1fr) max-content') })
test('groups show their label, and an empty group is not drawn', () => { render(<List columns={cols} rowKey={(r) => r.id} empty={{ title: 'Nothing to do' }} groups={[{ key: 'o', label: 'Overdue', rows: [a] }, { key: 't', label: 'Today', rows: [] }, { key: 'w', label: 'This week', rows: [b] }]} />); expect(screen.getByText('Overdue')).toBeInTheDocument(); expect(screen.queryByText('Today')).toBeNull(); expect(screen.getByText('Print price cards')).toBeInTheDocument() })
test('no rows at all shows the empty state', () => { render(<List columns={cols} rowKey={(r) => r.id} empty={{ title: 'Nothing to do', hint: 'Add a task above.' }} groups={[{ key: 'o', label: 'Overdue', rows: [] }]} />); expect(screen.getByText('Nothing to do')).toBeInTheDocument(); expect(screen.queryByText('Overdue')).toBeNull() })
test('the header and every row share one column template', () => { const { container } = render(<List columns={cols} rows={[a, b]} rowKey={(r) => r.id} showHeader empty={{ title: 'x' }} />); const tracks = [...container.querySelectorAll<HTMLElement>('[data-list-row],[data-list-header]')].map((el) => el.style.gridTemplateColumns); expect(tracks).toHaveLength(3); expect(new Set(tracks).size).toBe(1) })
test('a row opens its page, and the leading control is not inside the link', () => { render(<List columns={cols} rows={[a]} rowKey={(r) => r.id} rowHref={(r) => `/tasks/${r.id}`} leading={() => <button>check</button>} empty={{ title: 'x' }} />); expect(screen.getByRole('link', { name: /File sales tax/ })).toHaveAttribute('href', '/tasks/1'); expect(screen.getByRole('button', { name: 'check' }).closest('a')).toBeNull() })
test('a very long title cannot push the columns', () => { const { container } = render(<List columns={cols} rows={[{ id: '3', title: 'x'.repeat(200), due: 'Dec 13' }]} rowKey={(r) => r.id} empty={{ title: 'x' }} />); expect(container.querySelector('[data-list-cell="title"]')!.className).toMatch(/min-w-0/) })
```

- [ ] **Step 2:** Run `npm run test`. Expected: FAIL.
- [ ] **Step 3:** Implement. Mark rows `data-list-row`, the header `data-list-header`, cells `data-list-cell={column.key}`.
- [ ] **Step 4:** Run `npm run test && npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** (`Kit: the list every tool uses`).

### Task 6: Login

**Files:**
- Create: `src/db/index.ts`, `src/auth/credentials.ts`, `src/auth/options.ts`, `src/auth/access.ts`, `src/auth/paths.ts`, `src/middleware.ts`, `src/app/api/auth/[...nextauth]/route.ts`, `src/app/login/page.tsx`, `src/app/login/LoginForm.tsx`, `src/types/next-auth.d.ts`
- Test: `src/auth/credentials.test.ts`, `src/auth/access.test.ts`, `src/auth/paths.test.ts`

**Interfaces (consumes `TextField`, `Button`, `Card`, `Text` from the kit; produces):**

```ts
// db/index.ts — the Neon HTTP client; null when DATABASE_URL is missing (same pattern as ~/code/labs/src/lib/db/index.ts)
export const db: ReturnType<typeof drizzle<typeof schema>> | null
// auth/credentials.ts
export type Role = 'admin' | 'creator'
export interface SessionUser { id: string; email: string; name: string; role: Role }
export interface UserRecord { id: string; email: string; name: string; password: string; role: string }
export function normalizeEmail(typed: string): string                    // trimmed, lower case
export function roleOf(stored: string): Role                             // 'admin' → 'admin'; anything else → 'creator'
export async function verifyCredentials(email: string, password: string, findUser: (email: string) => Promise<UserRecord | null>): Promise<SessionUser | null>
// auth/options.ts
export const authOptions: NextAuthOptions   // credentials, JWT, maxAge 30 days, pages.signIn '/login'; id and role carried in the token and on session.user
// auth/access.ts
export const SECTIONS = ['home', 'projects', 'calendar', 'orders', 'products', 'expenses', 'settings', 'kit'] as const
export type Section = (typeof SECTIONS)[number]
export function canSee(role: Role, section: Section): boolean            // admin: all; creator: home, projects, calendar
export async function getSessionUser(): Promise<SessionUser | null>
export async function requireSection(section: Section): Promise<SessionUser>   // no session → redirect('/login'); not allowed → redirect('/')
// auth/paths.ts
export const PUBLIC_PREFIXES: readonly string[]                          // '/login', '/api/auth', '/_next', '/fonts', '/images', '/favicon'
export function isPublicPath(pathname: string): boolean
export function safeCallbackUrl(raw: string | null | undefined): string   // a same-site path, or '/'
```

Decisions: `findUser` in `options.ts` matches `lower(users.email)` against the normalised email. The session and cookie settings are NextAuth's defaults, as in labs (`~/code/labs/src/lib/auth.ts`), so one secret serves both sites. The middleware sends a signed-out page request to `/login?callbackUrl=<path and query>`, answers a signed-out `/api/*` request with `401 { error: 'Sign in to use this API' }`, and sends a signed-in visit to `/login` on to `safeCallbackUrl`. The login page is a Card with Email, Password and a primary "Sign in" Button, centred on the cream page under the logo (`/images/logo_main.png`); a refused sign-in shows "Wrong email or password." in place, with both fields kept.

- [ ] **Step 1: Write the failing tests.**

```ts
// credentials.test.ts — hash 'secret' with bcryptjs in a beforeAll
const user = (role: string): UserRecord => ({ id: 'u1', email: 'thomas@squarage.com', name: 'Thomas', password: hash, role })
const find = (u: UserRecord | null) => vi.fn(async () => u)
test('the right password signs in', async () => expect(await verifyCredentials('thomas@squarage.com', 'secret', find(user('admin')))).toEqual({ id: 'u1', email: 'thomas@squarage.com', name: 'Thomas', role: 'admin' }))
test('capitals and stray spaces in the email still sign in', async () => { const f = find(user('admin')); expect(await verifyCredentials('  Thomas@Squarage.com ', 'secret', f)).not.toBeNull(); expect(f).toHaveBeenCalledWith('thomas@squarage.com') })
test('a wrong password, an unknown email and empty fields are refused', async () => { expect(await verifyCredentials('thomas@squarage.com', 'nope', find(user('admin')))).toBeNull(); expect(await verifyCredentials('x@y.com', 'secret', find(null))).toBeNull(); expect(await verifyCredentials('', 'secret', find(user('admin')))).toBeNull(); expect(await verifyCredentials('thomas@squarage.com', '', find(user('admin')))).toBeNull() })
test('an old role value gets the least access', async () => { expect((await verifyCredentials('thomas@squarage.com', 'secret', find(user('user'))))!.role).toBe('creator'); expect(roleOf('')).toBe('creator'); expect(roleOf('ADMIN')).toBe('creator') })
```

```ts
// access.test.ts
test('admin sees everything', () => SECTIONS.forEach((s) => expect(canSee('admin', s)).toBe(true)))
test('creator sees Home, Projects and Calendar only', () => expect(SECTIONS.filter((s) => canSee('creator', s))).toEqual(['home', 'projects', 'calendar']))
```

```ts
// paths.test.ts
test.each([['/orders', '/orders'], ['/orders?tab=schedule', '/orders?tab=schedule'], [null, '/'], ['', '/'], ['https://evil.example/x', '/'], ['//evil.example', '/'], ['/\\evil.example', '/'], ['orders', '/'], ['/login', '/']])('safeCallbackUrl(%j) = %s', (raw, out) => expect(safeCallbackUrl(raw)).toBe(out))
test('public paths', () => { ['/login', '/api/auth/session', '/_next/static/a.js', '/fonts/a.woff2', '/images/logo_main.png', '/favicon.ico'].forEach((p) => expect(isPublicPath(p)).toBe(true)); ['/', '/orders', '/api/tasks', '/loginx', '/kit'].forEach((p) => expect(isPublicPath(p)).toBe(false)) })
```

- [ ] **Step 2:** Run `npm run test`. Expected: FAIL.
- [ ] **Step 3:** Implement to the interfaces and decisions.
- [ ] **Step 4:** Run `npm run test && npm run typecheck && npm run build`. Expected: PASS; the build lists `/login` and the middleware.
- [ ] **Step 5: Commit** (`Login against the shared users table`).

### Task 7: The shell and the six pages

**Files:**
- Delete: `src/app/page.tsx`
- Create: `src/shell/nav.ts`, `src/shell/Navigation.tsx`, `src/shell/AccountMenu.tsx`, `src/app/(office)/layout.tsx`, `src/app/(office)/page.tsx`, `src/app/(office)/{projects,calendar,orders,products,expenses,settings}/page.tsx`, `src/app/(office)/kit/page.tsx`, `tests/e2e/session.ts`, `tests/e2e/shell.spec.ts`
- Test: `src/shell/nav.test.ts`, `tests/e2e/shell.spec.ts`

**Interfaces (consumes `requireSection`, `canSee`, `Section`, `Role`, `SessionUser`; the kit; the four demo components; produces):**

```ts
// shell/nav.ts
export interface NavItem { section: Section; label: string; href: string }
export const NAV_ITEMS: readonly NavItem[]   // Home '/', Projects '/projects', Calendar '/calendar', Orders '/orders', Products '/products', Expenses '/expenses'
export function navFor(role: Role): NavItem[]
export function isActive(href: string, pathname: string): boolean
// tests/e2e/session.ts — a signed session cookie without a password or a database
export async function sessionCookie(user: SessionUser): Promise<{ name: string; value: string; domain: string; path: string }>   // next-auth/jwt encode with NEXTAUTH_SECRET; name 'next-auth.session-token'; domain 'localhost'
```

Decisions: `Navigation` is labs' bar made soft: `h-14 bg-cream border-b border-gray-200`, content `max-w-[1400px] mx-auto px-6`; left, the logo image (28px tall) and the word "Admin" in `text-squarage-green font-black`; then the items for the user's role (`text-sm font-medium`, the current one green, the others black with `hover:text-squarage-orange`); right, `AccountMenu`: a `Menu` under the user's `PersonChip` with Settings and Kit (admin only) and Sign out. These two files are the shell and live outside `src/kit`; they are the one listed exception to the kit rule (Task 8 names them). The office layout calls `getSessionUser()` (redirecting to `/login` without one), wraps the page in `ToastProvider`, and renders `<main>` at `max-w-[1400px] mx-auto px-6 py-8`. Each stub page calls `requireSection(<its section>)` and renders `PageHeader` with its name and an `EmptyState` titled "Not built yet" with the hint "Coming in stage N." (Home, Projects, Calendar, Expenses, Settings: 2; Orders: 3; Products: 4). `/kit` calls `requireSection('kit')` and renders `PageHeader title="Kit"` then `DisplayDemo`, `InputsDemo`, `OverlaysDemo`, `ListDemo`, each under a `SectionLabel`.

- [ ] **Step 1: Write the failing tests.**

```ts
// nav.test.ts
test('creator gets three items, admin six', () => { expect(navFor('creator').map((i) => i.label)).toEqual(['Home', 'Projects', 'Calendar']); expect(navFor('admin').map((i) => i.label)).toEqual(['Home', 'Projects', 'Calendar', 'Orders', 'Products', 'Expenses']) })
test('isActive', () => { expect(isActive('/', '/')).toBe(true); expect(isActive('/', '/projects')).toBe(false); expect(isActive('/orders', '/orders/123')).toBe(true); expect(isActive('/orders', '/orders-old')).toBe(false) })
```

```ts
// shell.spec.ts
const admin = { id: 'e2e-admin', email: 'a@example.com', name: 'Dylan Test', role: 'admin' as const }
const creator = { id: 'e2e-creator', email: 'c@example.com', name: 'Mateo Test', role: 'creator' as const }
test('signed out, a page sends you to login and remembers where you were going', async ({ page }) => { await page.goto('/orders'); await expect(page).toHaveURL(/\/login\?callbackUrl=%2Forders$/) })
test('signed out, the API answers 401', async ({ request }) => { expect((await request.get('/api/anything')).status()).toBe(401) })
test('admin sees six items and the kit', async ({ page, context }) => { await context.addCookies([await sessionCookie(admin)]); await page.goto('/'); await expect(page.getByRole('navigation').getByRole('link')).toHaveText(['Home', 'Projects', 'Calendar', 'Orders', 'Products', 'Expenses']); await page.goto('/kit'); await expect(page.getByRole('heading', { level: 1, name: 'Kit' })).toBeVisible() })
test('creator sees three items and is turned back from Orders and the kit', async ({ page, context }) => { await context.addCookies([await sessionCookie(creator)]); await page.goto('/orders'); await expect(page).toHaveURL('http://localhost:3100/'); await expect(page.getByRole('navigation').getByRole('link')).toHaveText(['Home', 'Projects', 'Calendar']); await page.goto('/kit'); await expect(page).toHaveURL('http://localhost:3100/') })
test('a wrong password says so and keeps the email', async ({ page }) => { await page.goto('/login'); await page.getByLabel('Email').fill('nobody@example.com'); await page.getByLabel('Password').fill('wrong'); await page.getByRole('button', { name: 'Sign in' }).click(); await expect(page.getByText('Wrong email or password.')).toBeVisible(); await expect(page.getByLabel('Email')).toHaveValue('nobody@example.com') })
test('every page has exactly one h1', async ({ page, context }) => { await context.addCookies([await sessionCookie(admin)]); for (const path of ['/', '/projects', '/calendar', '/orders', '/products', '/expenses', '/settings', '/kit']) { await page.goto(path); await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1) } })
```

Only the role's items are links inside the `<nav>` element; the logo and the account menu sit outside it, in the same bar.

- [ ] **Step 2:** Run `npm run test`. Expected: nav tests FAIL.
- [ ] **Step 3:** Implement. `playwright.config.ts` loads `.env.local` with `dotenv` so `sessionCookie` and the dev server share `NEXTAUTH_SECRET`; if `.env.local` is absent, stop and tell the orchestrator (Task 0).
- [ ] **Step 4:** Run `npm run test && npm run typecheck && npx playwright install chromium && npm run e2e`. Expected: PASS.
- [ ] **Step 5: Commit** (`The shell: navigation by role, six pages, the kit page`).

### Task 8: The kit rule, checked, and the docs

**Files:**
- Create: `scripts/kitRule.ts`, `scripts/verify-kit-rule.ts`, `CLAUDE.md`, `.claude/skills/kit/SKILL.md`, `.claude/skills/architecture/SKILL.md`, `README.md` (five lines pointing at `CLAUDE.md`)
- Modify: `package.json` (add `check`)
- Test: `scripts/kitRule.test.ts`

**Interfaces (produces):**

```ts
// scripts/kitRule.ts
export interface Violation { file: string; line: number; found: string; why: 'class' | 'element' }
export const EXEMPT: readonly string[]   // 'src/kit/', 'src/shell/Navigation.tsx', 'src/shell/AccountMenu.tsx'
export function isLayoutClass(token: string): boolean
export function findKitRuleViolations(source: string, file: string): Violation[]
// scripts/verify-kit-rule.ts: walks src/**/*.tsx, prints `file:line  found`, exits 1 on any violation
// package.json: "check": "npm run typecheck && npm run test && tsx scripts/verify-kit-rule.ts"
```

The rule, exactly: in a `.tsx` file outside `EXEMPT`, every class in a `className` string or template literal (variant prefixes such as `md:` and `hover:` stripped first; the static parts of a template checked, the `${…}` parts skipped) must be a layout class, and the raw elements `<button`, `<input`, `<select`, `<textarea`, `<table` are not allowed. Layout classes: `flex`, `inline-flex`, `grid`, `block`, `inline-block`, `hidden`, `contents`, `relative`, `absolute`, `sticky`, `fixed`, `truncate`, `sr-only`, `grow`, `shrink`, and anything starting with `flex-`, `grid-`, `col-`, `row-`, `gap-`, `space-`, `items-`, `justify-`, `self-`, `place-`, `content-`, `order-`, `basis-`, `grow-`, `shrink-`, `m-`, `mx-`, `my-`, `mt-`, `mr-`, `mb-`, `ml-`, `p-`, `px-`, `py-`, `pt-`, `pr-`, `pb-`, `pl-`, `w-`, `h-`, `min-w-`, `min-h-`, `max-w-`, `max-h-`, `size-`, `inset-`, `top-`, `right-`, `bottom-`, `left-`, `z-`, `overflow-`, and their negative forms (`-mt-2`).

- [ ] **Step 1: Write the failing tests.**

```ts
const v = (src: string, file = 'src/app/(office)/orders/page.tsx') => findKitRuleViolations(src, file).map((x) => x.found)
test('layout classes pass', () => expect(v('<div className="grid grid-cols-3 gap-6 md:grid-cols-2 -mt-2 min-w-0" />')).toEqual([]))
test('a home-made card is caught, class by class', () => expect(v('<div className="rounded-2xl border bg-white p-4" />')).toEqual(['rounded-2xl', 'border', 'bg-white']))
test('prefixes do not hide a class', () => expect(v('<div className="flex hover:bg-gray-100 md:text-lg" />')).toEqual(['hover:bg-gray-100', 'md:text-lg']))
test('template literals: the static parts are checked', () => expect(v('<div className={`flex shadow-lg ${wide ? "w-full" : ""}`} />')).toEqual(['shadow-lg']))
test('raw controls are caught', () => expect(v('<form><input name="a" /><button>Go</button><table /></form>')).toEqual(['<input', '<button', '<table']))
test('the kit and the shell are exempt', () => { expect(v('<div className="rounded-2xl" />', 'src/kit/Card.tsx')).toEqual([]); expect(v('<nav className="bg-cream" />', 'src/shell/Navigation.tsx')).toEqual([]) })
test('violations carry their line', () => expect(findKitRuleViolations('<div>\n  <p className="text-red-500" />\n</div>', 'src/app/x.tsx')[0]).toMatchObject({ line: 2, found: 'text-red-500', why: 'class' }))
```

- [ ] **Step 2:** Run `npm run test`. Expected: FAIL.
- [ ] **Step 3:** Implement the two scripts and add `check`. Run `npx tsx scripts/verify-kit-rule.ts`; fix any violation it finds in Tasks 6 and 7's files by using or extending a kit part, never by widening the rule.
- [ ] **Step 4: Write the docs.** `CLAUDE.md`, under 6,000 characters: what the app is and who uses it; the stack and commands (`dev` on 3100, `check`, `e2e`); the kit rule and its script; the database rules from Global Constraints (shared with labs, this repo owns the schema, never `push`, a copy for development, additive changes only); the branch and folder (`rebuild` in `~/code/admin_rebuild`, live admin on `main` in `~/code/admin_squarage`); the routes; pointers to the spec and to the skills. `kit/SKILL.md`: each part, what it is for, its props in one line, and the rule that a missing part is added to the kit with a demo and a test, never built on a page. `architecture/SKILL.md`: the file layout above and the shape every tool will follow (tables and queries, actions, page, Home card). Skill frontmatter is `name` and a `description` starting "Use when", with no `: ` inside it.
- [ ] **Step 5:** Run `npm run check && npm run build && npm run e2e`. Expected: all PASS, the rule script prints nothing and exits 0.
- [ ] **Step 6: Commit** (`The kit rule as a check; CLAUDE.md and the first skills`).

### Task 9 (orchestrator, with Dylan): the preview and the checkpoint

Not for a subagent.

- [ ] Review the whole branch against the spec and this plan (a fresh reviewer on the most capable model), and fix what it finds through the task's implementer.
- [ ] Tag `main` as `admin-v1` (the rollback point). Push `rebuild` to GitHub. This does not deploy the live admin: only `main` does.
- [ ] In Vercel, for the Preview environment of branch `rebuild` only: `DATABASE_URL` = the copy, `NEXTAUTH_SECRET` as production, `NEXTAUTH_URL` = the preview address. Confirm the preview builds and that a real account signs in.
- [ ] Checkpoint with Dylan on the preview: `/kit` first (the look), then the shell. His notes become kit changes before stage 2 is planned.

## Not in this stage

Any table or migration, tasks, projects, the calendar, Home's cards, expenses, settings, the email capture endpoint, orders, products, Stripe. The old admin stays live and unchanged.
