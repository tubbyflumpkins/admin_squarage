# New Admin, Stage 2: Office Tools — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fill the stage 1 shell with the office: tasks, projects, the calendar, Home, quick links, notes, expenses, settings and the account page, the public email capture endpoint, and the old to-dos and events carried over.

**Architecture:** Every tool has the shape the architecture skill describes: tables in `src/db/schema.ts`, reads in `src/<tool>/queries.ts`, writes as server actions in `src/<tool>/actions.ts`, a page under `src/app/(office)/`, and a Home card that renders the same list. Pure rules (grouping, repeats, carry-over mapping) live in their own files with unit tests. New tables arrive through SQL migration files applied by a script.

**Tech Stack:** As stage 1 (Next.js 15.5, React 19, TypeScript strict, Tailwind v4, drizzle-orm 0.45, Neon, next-auth v4, zod 4, vitest, Playwright). New in this stage: `resend` (Task 10 only).

**Spec:** `docs/superpowers/specs/2026-12-06-admin-rebuild-design.md` (stage 2 of its Stages section). Read it, `CLAUDE.md` and the `kit` and `architecture` skills before any task.

## Decisions taken for this stage

Dylan saw stage 1 and said: the logo should be the same one as labs, and continue. The orchestrator settled the open questions; each is Dylan's to overrule at the checkpoint.

- The bar and the login page show labs' animated logo (the rolling green tiles), then "Admin".
- A role change, or a removed user, takes effect on the next request: `getSessionUser` reads the user's row.
- Everyone can change their own password, on `/account`, from the account menu. Settings stays admin only.
- The full to-do list has a page, `/tasks` (Open and Done), reached from the Home card. It is not in the bar.
- Events are stored as studio wall-clock days and times, not instants. Everyone is in Los Angeles.
- A repeating event is edited as a whole series. No single-occurrence exceptions.
- The week view is seven day columns listing each day's items in time order. No hour ruler.
- Old to-dos with status `dead` are not carried over. They stay in the old table.
- Expense categories and paid-by names can be added, not renamed or removed (expenses store the name).
- Next stays on 15. No sign-in attempt limit is built (a Vercel firewall rule before the swap, Dylan's call).
- Tasks run one after another. The task that needs a new kit part adds it to `src/kit` with a demo and a test.

## Global Constraints

- Work only in `~/code/admin_rebuild` (branch `rebuild`). `~/code/admin_squarage` (the live admin, `main`), `~/code/labs` and `~/code/squarage` are read-only: read or copy files out of them, never write, never run their scripts.
- Never run `drizzle-kit push` and never add a script for it. Database changes are additive SQL files in `migrations/`, applied by `scripts/migrate.ts`. Never alter or drop an existing table, column or row of labs' tables or of `users`' shape.
- `.env.local` points at a copy of the database. Never edit it, print it, or run `vercel link` / `vercel env pull` (they overwrite it with live values). Every script that writes is a dry run unless `--apply` is given, and prints the database host's first label before anything else.
- The kit rule holds: outside `src/kit`, `src/shell/Navigation.tsx` and `src/shell/AccountMenu.tsx`, only layout classes and kit parts. A missing part goes into `src/kit` with a demo on `/kit` and a test. Never widen the rule or its exempt list.
- Every server action and API route starts with `await requireSectionForAction('<section>')`, written out in that function. Pages start with `await requireSection('<section>')`. Sections: tasks, quick links and notes are `home`; projects `projects`; calendar `calendar`; expenses `expenses`; settings `settings`; the account page `account`.
- Every action takes `unknown`, validates with zod, and returns `ActionResult` (Task 1). It never throws to the client and never returns a raw error message.
- Any address a person types and the app later renders as a link (project links, quick links) is accepted only when it parses as `http:` or `https:`. Test `javascript:alert(1)` and `data:` in the owning task.
- Days are `'YYYY-MM-DD'` strings in the studio's zone (`src/kit/days.ts`); times are `'HH:MM'` 24-hour strings; money is integer cents. No `Date` math outside `src/kit/days.ts` and the carry-over mappers.
- New row ids are `crypto.randomUUID()`.
- Tests never call Shopify, Resend or any outside service. Playwright runs against the copy that Dylan will look at: every row a spec creates has a title starting `E2E ` and is deleted by that spec, pass or fail.
- Copy a person reads: short sentences, plain words, no em dashes. One `primary` Button per view. Desktop only.
- Dev server: `http://127.0.0.1:3100`, never `localhost`.
- `npm run check` passes before every commit. Commit after each step group with only that task's files. End commit messages with `Co-Authored-By: Claude <model name> <noreply@anthropic.com>`. Do not push.
- Each tool task writes its own skill file under `.claude/skills/<tool>/SKILL.md` (what the tool is, its files, its rules, its traps) and adds one line for it to `CLAUDE.md`'s Skills list. Keep `CLAUDE.md` under 6,000 characters. No secrets, connection strings, database ids or email addresses in docs or comments.

## Review Focus

Each line is pinned by a test in the task named.

1. A monthly task due Jan 31, completed, makes the next one due Feb 28 (Feb 29 in a leap year), and the one after that Mar 31, not Mar 28 (Task 4).
2. Completing the same task twice (a double click, two tabs) makes one next task, not two (Task 4).
3. A carried-over to-do whose date was stored at 00:00 UTC keeps the date that was typed, not the day before; an all-day event stored 07:00Z to 06:59Z next day is one studio day (Task 11).
4. A creator who calls an expenses or settings action directly is refused; an admin cannot take admin away from themselves or from the last admin (Tasks 8 and 9).
5. A weekly event that started last year shows in this month; an event that ends before it starts is refused (Task 6).

## File Structure

```
migrations/0001_office_tools.sql          the stage's new tables
scripts/migrate.ts                        applies pending migration files (dry run unless --apply)
scripts/add-expenses.ts                   adds expenses from a JSON file (dry run unless --apply)
scripts/carry-over-todos.ts, carry-over-events.ts
src/lib/result.ts, action.ts              ActionResult; turning a thrown error into one
src/lib/url.ts                            safeHttpUrl
src/tasks/      groups.ts repeat.ts queries.ts actions.ts TaskList.tsx TaskDialog.tsx QuickAdd.tsx
src/projects/   queries.ts actions.ts ProjectLinks.tsx ProjectNotes.tsx ProjectActions.tsx
src/calendar/   occurrences.ts range.ts queries.ts actions.ts CalendarView.tsx EventDialog.tsx
src/links/      queries.ts actions.ts LinksCard.tsx
src/notes/      queries.ts actions.ts NotesCard.tsx
src/expenses/   dates.ts queries.ts actions.ts ExpenseList.tsx ExpenseDialog.tsx
src/settings/   users.ts queries.ts actions.ts UsersCard.tsx LeadTimeCard.tsx PasswordForm.tsx
src/email-capture/  subscribe.ts discount.ts welcomeEmail.ts validate.ts
src/carryover/  todos.ts events.ts
src/app/(office)/tasks/{page.tsx,done/page.tsx}
src/app/(office)/projects/{page.tsx,done/page.tsx,[id]/page.tsx}
src/app/(office)/account/page.tsx
src/app/api/email-capture/public/subscribe/route.ts
src/kit/  AnimatedLogo TimeField NumberField Notice IconButton Divider Loading MonthGrid WeekColumns LinkIcon (new parts)
```

## Task order

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 → 10 → 11 → 12 (orchestrator).

---

### Task 1: Tighten the checks, the session and the action shape

Stage 1's final review parked these. They come first because every later task writes actions.

**Files:**
- Modify: `scripts/guards.ts`, `scripts/guards.test.ts`, `scripts/verify-guards.ts`, `scripts/kitRule.ts`, `scripts/kitRule.test.ts`, `src/auth/access.ts`, `src/auth/sections.ts`, `src/app/login/LoginForm.tsx`, `package.json` (dev script), `CLAUDE.md`, `.claude/skills/kit/SKILL.md`, `.claude/skills/architecture/SKILL.md`
- Create: `src/lib/result.ts`, `src/lib/action.ts`, `src/lib/url.ts` (each with a `.test.ts`), `src/app/global-error.tsx`

**Interfaces:**
- Produces:
  - `src/lib/result.ts` (pure): `type ActionResult<T = undefined> = { ok: true; data: T } | { ok: false; message: string; fields?: Record<string, string> }`, `ok<T>(data?: T)`, `fail(message: string, fields?: Record<string, string>)`.
  - `src/lib/action.ts` (server-only): `failureOf(error: unknown): ActionResult<never>`. An `AccessError` 401 gives `You are signed out. Sign in again.`; 403 gives `You cannot do that.`; a `ZodError` gives `Check the marked fields.` with `fields` keyed by the first path segment; anything else is logged (`console.error`) and gives `That did not save. Try again.`.
  - `src/lib/url.ts` (pure): `safeHttpUrl(text: string): string | null`. Trims; a bare `example.com/x` gets `https://`; returns the normalised address only for `http:` or `https:`, else null.
  - `Section` gains `'account'`, visible to both roles.
  - `getSessionUser()` reads the user's row by the token's id on each request (still one read per request through `cache`): the returned name, email and role are the row's; no row, or no database, means signed out.

- [ ] **Step 1: Guards check, failing tests first.** Add cases to `scripts/guards.test.ts` that must fail the check: a `'use server'` directive followed by code or a comment on the same line; a guard call inside a `//` or `/* */` comment; `requireSectionForAction(` without `await`; a file-level `'use server'` file where one exported async function has the guard and another has not; a function-level `'use server'` inside a function with no guard; a `route.ts` or `route.js` under `src/app/` outside `api/` with no guard; an exported `GET`/`POST`/`PUT`/`PATCH`/`DELETE`/`OPTIONS`/`HEAD` handler beside a guarded one. And cases that must pass: each exported function awaits the guard as its first statement inside `try` or at top level; `// public: <reason>` on line 1; `src/app/api/auth/` is skipped.
- [ ] **Step 2: Make them pass.** Strip comments and string contents before matching; check each exported function of a `'use server'` file and each handler of a route file separately; walk all of `src/`. Run `npx vitest run scripts/guards.test.ts`. Expected: PASS.
- [ ] **Step 3: Kit rule, failing tests first.** Must not flag: `'Thin border around the ring'`, `'Shows the text-only version'`, an `aria-label` phrase with "shadow" and "outline" in it. Must flag: `'rounded-2xl border-gray-200'`, `'hover:bg-gray-100 text-sm'`, `'[&>p]:text-red-500 font-bold'`, a `<style>` element, `dangerouslySetInnerHTML`. Rule: a class constant needs two tokens that are shaped like real classes (after stripping variants), at least one of them decoration; a plain English word (`border`, `ring`, `shadow`, `outline`, `italic`, `underline`, `uppercase`) counts only when every token in the string is class-shaped.
- [ ] **Step 4: Make them pass.** Run `npx vitest run scripts/kitRule.test.ts` and `npx tsx scripts/verify-kit-rule.ts`. Expected: PASS, exit 0.
- [ ] **Step 5: `result.ts`, `action.ts`, `url.ts`** with tests for every branch above. `safeHttpUrl` tests: `javascript:alert(1)`, `data:text/html,x`, ` HTTPS://Example.com/a b `, `example.com`, `//evil.example`, empty.
- [ ] **Step 6: The session reads the row.** Tests in `src/auth/access.test.ts` (mock the database module): a token for a user whose row now says `creator` yields `creator`; a token whose row is gone yields null; the database is read once when `getSessionUser` is called twice in a request. Add `'account'` to `SECTIONS` and to the creator's sections, with a test.
- [ ] **Step 7: Sign-in when the server cannot be reached.** `LoginForm` shows `Could not reach the server. Try again.` when the sign-in request itself fails (rejects, or answers with a status that is not next-auth's credentials refusal), and keeps `Wrong email or password.` for a real refusal. Test both.
- [ ] **Step 8: Small ones.** `dev` script serves 127.0.0.1 without the cross-origin warning (`next dev -H 127.0.0.1 -p 3100`, or `allowedDevOrigins`; start it and confirm the warning is gone). `src/app/global-error.tsx`: a plain page, no error text shown. Remove the em dash in `src/kit/Dialog.tsx`'s comment.
- [ ] **Step 9: Make the docs true.** `CLAUDE.md` and both skills state what the guards check and the kit rule now do and what they still cannot see; add the action shape, `failureOf`, `safeHttpUrl` and "the session reads the row" to the architecture skill.
- [ ] **Step 10:** `npm run check && npm run build && npm run e2e`. Expected: all pass. Commit.

---

### Task 2: Labs' logo and the kit parts the tools need

**Files:**
- Create in `src/kit/`: `AnimatedLogo.tsx`, `TimeField.tsx`, `NumberField.tsx`, `Notice.tsx`, `IconButton.tsx`, `Divider.tsx`, `Loading.tsx`; `src/app/(office)/loading.tsx`
- Modify: `src/kit/Button.tsx`, `src/kit/Dialog.tsx`, `src/kit/List.tsx`, their tests, `src/kit/demos/*Demo.tsx`, `src/kit/COPIED.md`, `src/shell/Navigation.tsx`, `src/app/login/page.tsx`, `.claude/skills/kit/SKILL.md`, `tests/e2e/kit.spec.ts`, `tests/e2e/shell.spec.ts`

**Interfaces:**
- Produces (each a default export of its own file):
  - `AnimatedLogo`: labs' `src/components/navigation/AnimatedLogo.tsx` copied verbatim (named exports `hasAnimatedThisPageLoad`, `skipAnimation` kept), recorded in `COPIED.md`.
  - `TimeField`: `label`, `value: string | null` (`'HH:MM'`), `onChange(time | null)`, `name?`, `required?`, `disabled?`, `error?`. The browser's time input.
  - `NumberField`: `label`, `value: number | null`, `onChange(n | null)`, `min?`, `max?`, `suffix?` (such as "days"), `name?`, `required?`, `disabled?`, `error?`. Whole numbers only.
  - `Notice`: `tone: 'danger' | 'ok' | 'neutral'`, `children`. The message a form shows above its buttons. `role="alert"` for `danger`.
  - `IconButton`: `label` (accessible name), `icon: 'left' | 'right' | 'plus' | 'close' | 'more'`, `onClick?`, `href?`, `disabled?`. A round quiet button with an inline SVG.
  - `Divider`: a thin gray line. No props.
  - `Loading`: `label?` (default "Loading"). A quiet centred line.
  - `Button`: gains `size?: 'md' | 'sm'` and `busy?: boolean` (disabled, `aria-busy`, same width). All three variants are one height per size; state the real heights in the skill.
  - `List`: gains `onRowSelect?(row)`. With it the whole row is pressable (the first column is wrapped in the kit's own pressable element, as `rowHref` wraps it in a link), Enter and Space select, and `leading` / `trailing` controls still work above it. `rowHref` and `onRowSelect` together is a type error.
  - `Dialog`: closes on the backdrop only when the press started and ended on the backdrop.

- [ ] **Step 1: The logo.** Copy `AnimatedLogo.tsx` from labs. In `Navigation.tsx` render it exactly as labs' `Navigation.tsx` lines 54 to 62 do (`className="h-[28px]"`, `instanceId="nav"`, "Admin" in place of "Labs", fading in when the animation completes). On the login page use it as labs' `src/app/login/page.tsx` does. Remove `public/images/logo_main.png` if nothing else uses it. Update `tests/e2e/shell.spec.ts` (the link to Home is still named "Squarage Admin" or similar; assert it). Honour reduced motion: with `prefers-reduced-motion: reduce` the logo shows at once (add that to the copy if labs lacks it and record the change in `COPIED.md`).
- [ ] **Step 2: Tests first for each new part and each changed part** (`*.test.tsx` beside it): the props above, the accessible name, disabled and error states; `Button busy` is not clickable; `List onRowSelect` fires on click and on Enter, and not when the `leading` control is clicked; `Dialog` stays open on press-inside/release-on-backdrop and press-on-backdrop/release-inside. Run them. Expected: FAIL.
- [ ] **Step 3: Build the parts.** `TimeField` and `NumberField` use `Field`, `controlProps` and `inputClass` from `src/kit/Field.tsx` so they match the other fields. Expected: tests PASS.
- [ ] **Step 4: Demos.** Every new part and prop appears on `/kit` in every state. `src/app/(office)/loading.tsx` renders `Loading`. Add each to `tests/e2e/kit.spec.ts`.
- [ ] **Step 5: The skill.** Add each part and prop to `.claude/skills/kit/SKILL.md` in its one-line form.
- [ ] **Step 6:** `npm run check && npm run build && npm run e2e`. Expected: all pass. Commit.

---

### Task 3: Migrations and the stage's tables

**Files:**
- Create: `migrations/0001_office_tools.sql`, `scripts/migrate.ts`, `scripts/migrations.ts` (pure core) + `scripts/migrations.test.ts`, `src/settings/queries.ts` + test
- Modify: `src/db/schema.ts`, `package.json` (script `migrate`), `.claude/skills/architecture/SKILL.md`, `CLAUDE.md`

**Interfaces:**
- Produces, in `src/db/schema.ts` (drizzle names in brackets). All ids `varchar(255)` primary keys; all `created_at` / `updated_at` are `timestamp with time zone not null default now()`:
  - `projects` (`projects`): `name text not null`, `notes text not null default ''`, `done_at timestamptz null`.
  - `project_links` (`projectLinks`): `project_id` → `projects.id` on delete cascade, `label text not null`, `url text not null`, `position integer not null default 0`.
  - `tasks` (`tasks`): `title text not null`, `owner_id varchar(255) null` → `users.id` on delete set null, `due_day date null`, `notes text not null default ''`, `project_id null` → `projects.id` on delete cascade, `repeat varchar(20) null` (`weekly` | `monthly` | `quarterly` | `yearly`), `repeat_anchor_day smallint null` (the day of the month the series aims for), `repeat_of_id varchar(255) null` (the task whose completion made this one; no foreign key), `completed_at timestamptz null`, `legacy_todo_id varchar(255) null unique`. Indexes on `(completed_at, due_day)` and `project_id`. A check: `repeat` is null or one of the four.
  - `events` (`events`): `title text not null`, `start_day date not null`, `end_day date not null`, `start_time varchar(5) null`, `end_time varchar(5) null` (both null means all day), `location text not null default ''`, `notes text not null default ''`, `repeat varchar(20) null` (`daily` | `weekly` | `monthly` | `yearly`), `repeat_until date null`, `project_id null` → `projects.id` on delete set null, `legacy_event_id varchar(255) null unique`. Checks: `end_day >= start_day`; the two times are both null or both set. Indexes on `start_day` and `project_id`.
  - `settings` (`settings`): `key varchar(100) primary key`, `value text not null`, `updated_at`.
  - `admin_migrations`: `name varchar(255) primary key`, `applied_at`. Created by the script itself if missing, and declared in the schema.
  - Date columns use drizzle's `date(..., { mode: 'string' })` so they read as `Day`.
  - `src/settings/queries.ts`: `getLeadTimeDays(): Promise<number>` (the `lead_time_days` setting, 30 when unset or unreadable).
- `scripts/migrate.ts`: `npm run migrate` lists pending files and the database host's first label, and changes nothing; `npm run migrate -- --apply` applies each pending file in name order, each in one transaction with its `admin_migrations` row. A file already recorded is skipped. A file that fails stops the run.

- [ ] **Step 1: Tests first** for the pure core (`pendingMigrations(files: string[], applied: string[]): string[]`: name order, skips applied, refuses a name that is not `NNNN_words.sql`). Expected: FAIL, then implement, PASS.
- [ ] **Step 2: Write the SQL file by hand** with `create table if not exists` and `create index if not exists`. It only creates. Declare the same tables in `src/db/schema.ts`.
- [ ] **Step 3: Dry run.** `npm run migrate`. Expected: lists `0001_office_tools.sql`, prints the host label the orchestrator's dispatch names, writes nothing. If the label is anything else, STOP and report.
- [ ] **Step 4: Apply to the copy.** `npm run migrate -- --apply`, then `npm run migrate` again. Expected: the second run lists nothing pending.
- [ ] **Step 5: Prove the schema matches.** A script-free check: a vitest file (skipped when `DATABASE_URL` is unset) that selects zero rows from each new table through drizzle and reads `getLeadTimeDays()` as 30.
- [ ] **Step 6:** Write the migration rules into the architecture skill (how to add one, dry run first, production only with Dylan's go after a snapshot). `npm run check && npm run build`. Commit.

---

### Task 4: Tasks

**Files:**
- Create: `src/tasks/groups.ts`, `repeat.ts` (+ tests), `queries.ts`, `actions.ts` (+ test), `TaskList.tsx`, `TaskDialog.tsx`, `QuickAdd.tsx` (+ tests), `src/app/(office)/tasks/page.tsx`, `src/app/(office)/tasks/done/page.tsx`, `tests/e2e/tasks.spec.ts`, `.claude/skills/tasks/SKILL.md`

**Interfaces:**
- Consumes: Task 1's `ActionResult`, `failureOf`; Task 2's `List onRowSelect`, `Notice`, `Button busy`; Task 3's `tasks`, `projects`, `users`.
- Produces:
  - `type TaskRow = { id: string; title: string; ownerId: string | null; ownerName: string | null; dueDay: Day | null; notes: string; projectId: string | null; projectName: string | null; repeat: Repeat | null; completedAt: string | null }`; `type Repeat = 'weekly' | 'monthly' | 'quarterly' | 'yearly'`.
  - `groups.ts` (pure): `groupTasks(rows: TaskRow[], today: Day): { key: 'overdue' | 'today' | 'week' | 'later' | 'none'; label: string; rows: TaskRow[]; tone?: 'danger' }[]` with labels Overdue, Today, This week, Later, No date. "This week" is after today up to `endOfWeek(today)`. Inside a group: by due day, then title.
  - `repeat.ts` (pure): `nextDueDay(due: Day, repeat: Repeat, anchorDay: number): Day`. Monthly, quarterly and yearly aim for `anchorDay` and clamp to the month's length.
  - `queries.ts`: `listOpenTasks(opts: { ownerId?: string; projectId?: string }): Promise<TaskRow[]>`, `listDoneTasks(opts: { projectId?: string; limit?: number }): Promise<TaskRow[]>` (newest first, default 200), `countDoneTasks(projectId?: string): Promise<number>`, `listPeople(): Promise<{ id: string; name: string }[]>` (all users, by name).
  - `actions.ts` (section `home`): `addTask({ title, ownerId?, dueDay?, projectId? })`, `updateTask({ id, title, ownerId, dueDay, notes, projectId, repeat })`, `completeTask({ id })`, `reopenTask({ id })`, `deleteTask({ id })`. Each returns `ActionResult` and revalidates `/`, `/tasks`, `/tasks/done`, `/projects`, `/calendar`, and the task's project page.
  - `TaskList` (client): `rows: TaskRow[]`, `today: Day`, `people`, `projects: { id: string; name: string }[]`, `showOwner?: boolean`, `showProject?: boolean`, `dense?: boolean`, `grouped?: boolean` (default true), `empty: { title: string; hint?: string }`. Renders the kit `List` with a `CheckCircle` in `leading`; selecting a row opens `TaskDialog`.
  - `QuickAdd` (client): `defaults: { ownerId?: string; projectId?: string }`. One line and Enter.

**Rules:**
- `completeTask` on a task already completed does nothing and returns ok. Completing a repeating task that has a due day inserts the next task in the same transaction: same title, owner, notes, project, repeat and anchor; `due_day = nextDueDay(...)`; `repeat_of_id` = the completed task. The insert is guarded so two racing completions make one successor (complete with `update ... where completed_at is null returning`, and insert only when a row came back).
- A repeat needs a due day: `updateTask` refuses a repeat with no due day (`fields.dueDay`). Setting a repeat stores the due day's day-of-month as `repeat_anchor_day`.
- `reopenTask` clears `completed_at`, and deletes the successor it made if that successor is still open and unedited (`updated_at = created_at`).
- An owner id must be a real user; a project id must be a real project.
- A checked row leaves the list at once (optimistic), and comes back with a danger toast if the action fails.
- `/tasks`: `PageHeader` "To-do", `Tabs` Open and Done, a `Segmented` Mine or Everyone kept in the address (`?who=everyone`; Mine is the default), `QuickAdd` (owner defaults to the signed-in person on Mine, nobody on Everyone), the grouped list. `/tasks/done`: completed tasks, newest first, the circle un-completes; `?project=<id>` narrows it.
- Empty copy: "Nothing to do." / "Add a task above."

- [ ] **Step 1: Tests first, pure rules.** `groups.test.ts`: with today `2026-12-09` (a Wednesday), tasks due `2026-12-08`, `2026-12-09`, `2026-12-13`, `2026-12-14` and none land in Overdue, Today, This week, Later, No date; empty groups are returned empty. `repeat.test.ts`: `nextDueDay('2026-01-31','monthly',31)` is `2026-02-28`; `nextDueDay('2026-02-28','monthly',31)` is `2026-03-31`; `nextDueDay('2028-01-31','monthly',31)` is `2028-02-29`; weekly adds 7 days across a clock change (`2026-03-06` → `2026-03-13`); quarterly `2026-11-30` → `2027-02-28`; yearly `2028-02-29` → `2029-02-28`. Expected: FAIL.
- [ ] **Step 2: Implement `groups.ts` and `repeat.ts`.** Expected: PASS.
- [ ] **Step 3: Tests first, actions** (mock the database module and `requireSectionForAction`): a refused session returns `ok: false` and writes nothing; a blank title returns `fields.title`; a repeat without a due day returns `fields.dueDay`; completing a completed task makes no successor; an unknown owner is refused. Expected: FAIL.
- [ ] **Step 4: Implement `queries.ts` and `actions.ts`.** Expected: PASS.
- [ ] **Step 5: `TaskList`, `TaskDialog`, `QuickAdd`** with component tests: the dialog saves through a real form submit; Enter in `QuickAdd` adds and clears the line; a failed action shows a `Notice`.
- [ ] **Step 6: The two pages.**
- [ ] **Step 7: `tests/e2e/tasks.spec.ts`:** add `E2E task`, see it under No date, give it today's date and a monthly repeat in the dialog, check it off, see next month's copy under Later, open Done and un-complete it, see the copy gone. A creator session can do the same. Clean up.
- [ ] **Step 8:** The skill file. `npm run check && npm run build && npm run e2e`. Commit.

---

### Task 5: Projects

**Files:**
- Create: `src/projects/queries.ts`, `actions.ts` (+ test), `ProjectLinks.tsx`, `ProjectNotes.tsx`, `ProjectActions.tsx`, `NewProject.tsx`, `src/app/(office)/projects/done/page.tsx`, `src/app/(office)/projects/[id]/page.tsx`, `tests/e2e/projects.spec.ts`, `.claude/skills/projects/SKILL.md`
- Modify: `src/app/(office)/projects/page.tsx`

**Interfaces:**
- Consumes: Task 4's `TaskList`, `QuickAdd`, `listOpenTasks`, `countDoneTasks`, `listPeople`; `safeHttpUrl`.
- Produces:
  - `queries.ts`: `listProjects(status: 'open' | 'done'): Promise<{ id: string; name: string; nextDay: Day | null; openTasks: number; doneAt: string | null }[]>` (`nextDay` is the earliest of the open tasks' due days and, once Task 6 exists, upcoming event days; open projects by `nextDay` with none last, then name), `getProject(id): Promise<{ id; name; notes; doneAt; links: { id; label; url }[] } | null>`, `listProjectNames(): Promise<{ id: string; name: string }[]>` (open projects, for pickers).
  - `actions.ts` (section `projects`): `createProject({ name })` → `ActionResult<{ id: string }>`, `renameProject({ id, name })`, `saveProjectNotes({ id, notes })`, `setProjectDone({ id, done })`, `deleteProject({ id })`, `addProjectLink({ projectId, label, url })`, `updateProjectLink({ id, label, url })`, `removeProjectLink({ id })`.

**Rules:**
- `/projects`: `Tabs` Open and Done; a `List` of name, next date (`formatDay`), "3 left"; a row opens the project; a primary "New project" button opens a one-field dialog and lands on the new project. Empty copy: "No projects yet." / "A project is something you are working toward, like a pop-up."
- `/projects/[id]`: the layout in the spec's sketch. `PageHeader` with the name and, beneath, the next date; a `Menu` with Rename, Mark done (or Reopen), Delete. Three cards side by side: To-do (`QuickAdd` with this project, `TaskList` with `showProject={false}`, and "Done (3)" as a `TextLink` to `/tasks/done?project=<id>`), Links, Notes. Task 6 adds the project's events under them.
- A link's address goes through `safeHttpUrl`; a refused one returns `fields.url` with "Use a web address that starts with http or https." Links open in a new tab with `rel="noopener noreferrer"`.
- Notes are one multi-line field with a Save button that is busy while saving; leaving the page with unsaved notes is not guarded.
- Delete asks first in a `Dialog` that says what goes: "Delete this project? Its 4 tasks and 2 links go with it. Calendar events stay." The unknown id is a `notFound()`.
- Marking a project done leaves its tasks as they are.

- [ ] **Step 1: Tests first, actions:** a creator may create (section `projects`); `javascript:alert(1)` and `data:text/html,x` are refused as link addresses; a blank name returns `fields.name`; deleting an unknown id returns ok false. Expected: FAIL.
- [ ] **Step 2: Implement queries and actions.** Expected: PASS.
- [ ] **Step 3: The pages and client parts**, with a component test for `ProjectLinks` (add, edit, remove, the refused address shows its message).
- [ ] **Step 4: `tests/e2e/projects.spec.ts`:** create `E2E project`, add a task with a due date, see "1 left" and the date on `/projects`, add a link, save notes, reload and see them, mark done and find it under Done, delete it. Clean up.
- [ ] **Step 5:** The skill file. Add `listProjectNames` to `TaskDialog`'s project picker wherever Task 4 left it empty. `npm run check && npm run build && npm run e2e`. Commit.

---

### Task 6: Calendar

**Files:**
- Create: `src/kit/MonthGrid.tsx`, `src/kit/WeekColumns.tsx` (+ tests, demos), `src/calendar/occurrences.ts`, `range.ts` (+ tests), `queries.ts`, `actions.ts` (+ test), `CalendarView.tsx`, `EventDialog.tsx`, `tests/e2e/calendar.spec.ts`, `.claude/skills/calendar/SKILL.md`
- Modify: `src/app/(office)/calendar/page.tsx`, `src/kit/days.ts` (+ test), `src/projects/queries.ts` (`nextDay` counts events), `src/app/(office)/projects/[id]/page.tsx` (the project's events)

**Interfaces:**
- Consumes: `TimeField`, `IconButton`, `Segmented`, `TaskDialog`, `listOpenTasks`, `listProjectNames`.
- Produces:
  - `src/kit/days.ts` gains `addMonths(day, n)` (clamped), `startOfMonth(day)`, `endOfMonth(day)`, `daysBetween(a, b): Day[]` (inclusive), `weekdayOf(day): 0..6` (Monday 0), `formatTime('HH:MM'): string` ("9am", "2:30pm"), `formatMonth(day): string` ("December 2026").
  - `type EventRow = { id; title; startDay: Day; endDay: Day; startTime: string | null; endTime: string | null; location: string; notes: string; repeat: 'daily' | 'weekly' | 'monthly' | 'yearly' | null; repeatUntil: Day | null; projectId: string | null; projectName: string | null }`.
  - `occurrences.ts` (pure): `occurrencesBetween(event: EventRow, from: Day, to: Day): { startDay: Day; endDay: Day }[]`. A repeat keeps the event's length; monthly and yearly aim for the original day of the month and clamp; never more than 400 results.
  - `range.ts` (pure): `visibleRange(view: 'month' | 'week', day: Day): { from: Day; to: Day }` (a month shows whole weeks, Monday first).
  - `type CalendarItem = { kind: 'event'; id; title; day: Day; time: string | null; continues: boolean } | { kind: 'task'; id; title; day: Day; ownerName: string | null }`.
  - `queries.ts`: `listCalendarItems(from: Day, to: Day): Promise<CalendarItem[]>` (events expanded, one item per day an event covers; open tasks with a due day in range), `getEvent(id)`, `listUpcomingEvents(opts: { projectId?: string; from: Day; to?: Day; limit?: number }): Promise<{ id; title; day: Day; time: string | null }[]>`.
  - `actions.ts` (section `calendar`): `saveEvent({ id?, title, startDay, endDay, allDay, startTime, endTime, location, notes, repeat, repeatUntil, projectId })`, `deleteEvent({ id })`.
  - Kit: `MonthGrid` (`month: Day`, `today: Day`, `items: Record<Day, { key: string; label: string; time?: string; quiet?: boolean; onSelect?(): void }[]>`, `onSelectDay?(day)`), six rows at most, Monday first, days outside the month quiet, today marked in green, at most four items a day then "2 more" which calls `onSelectDay`. `WeekColumns` (`weekStart: Day`, `today`, same `items`, `onSelectDay?`): seven columns, every item listed.

**Rules:**
- `/calendar?view=month|week&day=YYYY-MM-DD` (month and today by default; a bad value falls back, it never throws). Header: the month or week title, `IconButton` back and forward, a "Today" button, `Segmented` Month or Week, a primary "New event".
- Events and task due dates show together. A task shows its title with a quiet look; selecting it opens `TaskDialog`. Selecting an event opens `EventDialog`. Selecting an empty day opens `EventDialog` for a new all-day event on that day.
- `EventDialog`: title, an "All day" `Toggle`, start and end `DateField`, start and end `TimeField` when not all day, location, notes, repeat (`Select`: Does not repeat, Daily, Weekly, Monthly, Yearly), "Until" `DateField` when it repeats, project (`Select`). When the event has a project, the dialog lists that project's open tasks under the fields, with a `TextLink` to the project. A repeating event's dialog says "This changes every repeat."
- `saveEvent` refuses: a blank title; an end before the start (day, or time on the same day), with `fields.endDay` or `fields.endTime`; a time that is not `HH:MM`; `repeatUntil` before `startDay`. A timed event needs both times.

- [ ] **Step 1: Tests first, pure:** the new day helpers (`addMonths('2026-01-31', 1)` is `2026-02-28`; `visibleRange('month','2026-12-09')` is `2026-11-30` to `2027-01-03`; `formatTime('14:30')` is `2:30pm`, `'09:00'` is `9am`, `'00:00'` is `12am`). `occurrences.test.ts`: a weekly event from `2025-06-03` appears on every Tuesday of December 2026; with `repeatUntil: '2026-12-10'` it stops; a two-day event repeated monthly keeps two days; a monthly event on the 31st lands on Feb 28; a daily event over ten years is cut at 400. Expected: FAIL, then implement, PASS.
- [ ] **Step 2: Tests first, `saveEvent`:** each refusal above; a creator may save. Implement queries and actions. PASS.
- [ ] **Step 3: `MonthGrid` and `WeekColumns`** with tests (Monday first, today marked, "2 more", an item's `onSelect` does not also fire `onSelectDay`) and demos on `/kit`; add them to the kit skill.
- [ ] **Step 4: `CalendarView`, `EventDialog`, the page.** Add the project's upcoming events as a fourth card on the project page, and count them in `listProjects`' `nextDay`.
- [ ] **Step 5: `tests/e2e/calendar.spec.ts`:** make `E2E event` tomorrow at 2pm for an hour, see "2pm" on its day, switch to Week and see it, make it weekly and see it next week too, attach it to an `E2E project` with one open task and see the task in the dialog, delete all. A task with a due date shows on its day. Clean up.
- [ ] **Step 6:** The skill file. `npm run check && npm run build && npm run e2e`. Commit.

---

### Task 7: Home, quick links and notes

**Files:**
- Create: `src/kit/LinkIcon.tsx` (+ test, demo), `src/links/queries.ts`, `actions.ts` (+ test), `LinksCard.tsx`, `src/notes/queries.ts`, `actions.ts` (+ test), `NotesCard.tsx`, `src/home/ThisWeekCard.tsx`, `tests/e2e/home.spec.ts`, `.claude/skills/home/SKILL.md`
- Modify: `src/app/(office)/page.tsx`

**Interfaces:**
- Consumes: `TaskList`, `QuickAdd`, `listOpenTasks`, `listUpcomingEvents`, `listCalendarItems`, the existing `quick_links` and `notes` tables (unchanged; read the old behaviour in `~/code/admin_squarage/app/api/quick-links` and `app/api/notes`).
- Produces:
  - `links/actions.ts` (section `home`): `addLink({ name, url })`, `updateLink({ id, name, url })`, `removeLink({ id })`, `moveLink({ id, direction: 'up' | 'down' })`. Addresses go through `safeHttpUrl`.
  - `notes/actions.ts` (section `home`): `addNote({ title })` → `ActionResult<{ id: string }>`, `saveNote({ id, title, content })`, `deleteNote({ id })`.
  - Kit `LinkIcon`: `src: string | null`, `name: string`. A 16px rounded image; with no `src`, or when the image fails, the name's first letter in a quiet circle.

**Rules:**
- Home is one `PageHeader` ("Home") and four cards. My to-do is the largest (two thirds of the width): `Segmented` Mine or Everyone (`?who=everyone`), `QuickAdd`, the grouped `TaskList` with `dense`, the card's title linking to `/tasks`. Beside it, stacked: This week, Quick links, Notes. The order cards for stage 3 are not drawn yet. A creator sees the same four.
- This week: today to Sunday, events and due tasks by day (`formatDay`), dense, the title linking to `/calendar`. Empty copy: "Nothing on the calendar this week."
- Quick links: each a `LinkIcon` and its name, opening in a new tab; a row `Menu` with Edit, Move up, Move down, Remove; "Add link" in the card's action. The stored `favicon_url` is shown when there is one; a new link stores none.
- Notes: a note belongs to the person who wrote it. Each person sees their own, plus old notes that have no owner. The card lists titles, newest edit first; selecting one opens a `Dialog` with the title and a multi-line body and Save and Delete. A note with no owner can be edited by anyone; saving does not take it over.
- A person can only save or delete their own note or an ownerless one: the action checks the row, not the form.

- [ ] **Step 1: Tests first, actions:** a refused address; `moveLink` at either end does nothing; saving another person's note returns ok false and writes nothing; a creator may do all of these. Expected: FAIL, then implement, PASS.
- [ ] **Step 2: `LinkIcon`** with test and demo.
- [ ] **Step 3: The cards and the page.**
- [ ] **Step 4: `tests/e2e/home.spec.ts`:** Home shows the four cards for an admin and for a creator; add `E2E link`, move it up, remove it; add `E2E note`, write in it, reload, read it back, delete it; a task added on Home shows on `/tasks`. Clean up.
- [ ] **Step 5:** The skill file. `npm run check && npm run build && npm run e2e`. Commit.

---

### Task 8: Expenses

**Files:**
- Create: `src/expenses/dates.ts` (+ test), `queries.ts`, `actions.ts` (+ test), `ExpenseList.tsx`, `ExpenseDialog.tsx`, `ExpenseFilter.tsx`, `scripts/add-expenses.ts`, `scripts/expenseRows.ts` (pure) + test, `tests/e2e/expenses.spec.ts`, `.claude/skills/expenses/SKILL.md`
- Modify: `src/app/(office)/expenses/page.tsx`

**Interfaces:**
- Consumes: the existing `expenses`, `expense_categories`, `expense_paid_by` tables, unchanged. `expenses.category` and `expenses.paid_by` hold the lookup's name, not its id. `expenses.date` is a timestamp without time zone whose UTC calendar date is the day that was typed (rows sit at 19:00, 20:00 or 00:00).
- Produces:
  - `dates.ts` (pure): `dayOfStoredDate(at: Date | null): Day | null` (the UTC date), `storedDateOfDay(day: Day): Date` (noon UTC of that day, which the old admin also reads as the same day).
  - `type ExpenseRow = { id; day: Day | null; name; vendor; category; paidBy; costCents: number }`.
  - `queries.ts`: `listExpenses(filter: { year: number | null; month: number | null }): Promise<ExpenseRow[]>` (newest first, no date last), `expenseYears(): Promise<number[]>`, `listExpenseCategories(): Promise<string[]>`, `listPaidBy(): Promise<string[]>`.
  - `actions.ts` (section `expenses`): `saveExpense({ id?, day, name, vendor, category, paidBy, costCents })`, `deleteExpense({ id })`, `addExpenseCategory({ name })`, `addPaidBy({ name })`.
  - `scripts/add-expenses.ts <file.json>`: rows of `{ date: 'YYYY-MM-DD', name, vendor?, category, paidBy, cost: '12.50' | 1250 }` (a string is dollars, a number is cents). Prints a table of what it would add, flags any row that fails (bad date, unknown category or paid-by, unreadable cost) and any that matches an existing expense on date, name and cost. Adds nothing without `--apply`; with it, adds only when no row failed, and skips the matches unless `--include-duplicates`.

**Rules:**
- `/expenses?year=2026&month=12`: `Select` year (All years first) and month (All months), kept in the address; the current year and all months by default. Three `Stat`s above the list: Total, Count, and the largest category with its sum. The list: date, name, vendor, category, paid by, cost (right aligned, `Text numeric`); a row opens the dialog; a row `Menu` holds Delete, which asks first.
- The dialog is a real form: `DateField`, name, vendor, `Select` category, `Select` paid by, `MoneyField`. "New category" and "New paid by" are small dialogs reached from a `Menu` in the page header. A new lookup row gets the colour `#6b7280` (the column is required and the new admin shows no colours).
- `saveExpense` refuses a blank name, a missing or zero cost, a category or paid-by that is not in its lookup. A new name that already exists, compared without case, is refused.
- Only an admin reaches any of it: the page by `requireSection('expenses')`, the actions by `requireSectionForAction('expenses')`.

- [ ] **Step 1: Tests first, pure:** `dayOfStoredDate(new Date('2026-03-05T00:00:00Z'))` is `2026-03-05`; `...T19:00:00Z` and `...T20:00:00Z` the same; `dayOfStoredDate(storedDateOfDay(d))` is `d` for the last day of every month of 2026; null stays null. `expenseRows.test.ts`: each failing row above is flagged with its reason; `'12.5'` is 1250 cents; `1250` is 1250 cents; a duplicate is marked. Expected: FAIL, then implement, PASS.
- [ ] **Step 2: Tests first, actions:** a creator's session is refused and nothing is written; each refusal above. Implement queries and actions. PASS.
- [ ] **Step 3: The page, list, dialog, filter.**
- [ ] **Step 4: The script.** Dry run it against a three-row file in the scratch folder (one good, one bad category, one duplicate of an existing row) and paste the output into the report. Do not `--apply` real rows.
- [ ] **Step 5: `tests/e2e/expenses.spec.ts`:** an admin adds `E2E expense` for $12.50 today, sees it and the total change, edits the cost, deletes it; a creator opening `/expenses` lands on Home. Clean up.
- [ ] **Step 6:** The skill file (including how Claude adds expenses from a statement with the script). `npm run check && npm run build && npm run e2e`. Commit.

---

### Task 9: Settings and the account page

**Files:**
- Create: `src/settings/users.ts` (pure) + test, `src/settings/actions.ts` (+ test), `UsersCard.tsx`, `LeadTimeCard.tsx`, `PasswordForm.tsx`, `src/app/(office)/account/page.tsx`, `tests/e2e/settings.spec.ts`, `.claude/skills/settings/SKILL.md`
- Modify: `src/settings/queries.ts`, `src/app/(office)/settings/page.tsx`, `src/shell/AccountMenu.tsx`

**Interfaces:**
- Consumes: `users` (shape unchanged), `settings`, `normalizeEmail` and the bcrypt helpers in `src/auth/credentials.ts`, `NumberField`.
- Produces:
  - `users.ts` (pure): `roleChangeProblem(args: { actorId: string; targetId: string; newRole: Role; admins: string[] }): string | null` ("You cannot change your own role." / "There has to be one admin."), `passwordProblem(password: string): string | null` (at least 10 characters).
  - `queries.ts` gains `listUsers(): Promise<{ id; name; email; role: Role; createdAt: string }[]>`.
  - `actions.ts`: section `settings`: `addUser({ name, email, role, password })`, `setUserRole({ id, role })`, `resetUserPassword({ id, password })`, `saveLeadTime({ days })` (1 to 365). Section `account`: `changeOwnPassword({ current, next })`.

**Rules:**
- A new user's email is stored trimmed and lower-cased; an email already there, compared without case, is refused (`fields.email`). The stored role is exactly `admin` or `creator`. Passwords are hashed with bcrypt at cost 10, as the existing rows are. No action returns or logs a password or a hash.
- `setUserRole` goes through `roleChangeProblem`, with the admins read in the same transaction as the write.
- `changeOwnPassword` checks the current password against the signed-in user's own row (the id comes from the session, never from the form), and answers a wrong one with `fields.current`: "That is not your current password."
- `/settings` (admin): a Users card (`List`: name as `PersonChip`, email, role as a `Pill`, a row `Menu` with Make admin or Make creator, and Reset password) with "Add user"; a Lead time card (`NumberField` with the suffix "days", Save, and one quiet line: "An order is due this many days after it is paid."). The Stripe switches are stage 5 and are not drawn.
- `/account` (everyone): `PageHeader` "Account", the person's name and email, and the change-password form (current, new, new again). The account menu gains "Change password" for both roles.
- There is no delete user.

- [ ] **Step 1: Tests first, pure:** an actor changing their own role is refused; demoting the only admin is refused; demoting one of two admins is allowed; promoting is always allowed; a 9-character password is refused. Expected: FAIL, then implement, PASS.
- [ ] **Step 2: Tests first, actions:** a creator's session is refused by every settings action; `addUser` with `  New@Example.COM ` stores `new@example.com`; a duplicate differing only by case is refused; `changeOwnPassword` with a wrong current password writes nothing; lead time 0 and 366 are refused. Implement. PASS.
- [ ] **Step 3: The pages and the menu item.**
- [ ] **Step 4: `tests/e2e/settings.spec.ts`:** an admin adds `E2E Person` (an `@example.com` address), sees them listed as creator, makes them admin and creator again, resets their password; saves lead time 31 then 30; a creator opening `/settings` lands on Home and can open `/account`. The spec deletes the `E2E Person` row straight from the database in its cleanup (the app has no delete). The change-password flow is covered by the action tests only, so no real password changes.
- [ ] **Step 5:** The skill file. `npm run check && npm run build && npm run e2e`. Commit.

---

### Task 10: The email capture endpoint

The public website calls this today on the live admin. The rebuilt one must answer the same way to the same request, byte for byte in status and JSON shape.

**Files:**
- Read first: `~/code/admin_squarage/app/api/email-capture/public/subscribe/route.ts` (the contract), `~/code/admin_squarage/lib/shopify-admin.ts` (`createDiscountCode`), `~/code/admin_squarage/lib/email-validation.ts`, `~/code/admin_squarage/app/api/emails/` and `scripts/seed-welcome-template.ts` (the welcome email as it is sent today), `~/code/squarage/lib/emailCapture.ts` (the caller)
- Create: `src/email-capture/validate.ts`, `discount.ts`, `welcomeEmail.ts`, `subscribe.ts` (+ tests), `src/app/api/email-capture/public/subscribe/route.ts`, `tests/e2e/email-capture.spec.ts`, `.claude/skills/email-capture/SKILL.md`
- Modify: `src/auth/paths.ts` (+ test), `package.json` (`resend`), `CLAUDE.md`, `.claude/skills/architecture/SKILL.md`

**Interfaces:**
- Produces:
  - `subscribe.ts`: `handleSubscribe(input: { body: unknown; apiKey: string | null; ip: string; userAgent: string | undefined }, deps: { createDiscountCode(email: string): Promise<string | null>; sendWelcomeEmail(to: string, code: string): Promise<void>; now(): Date }): Promise<{ status: number; body: Record<string, unknown> }>`. All of the old route's branches, with the outside calls injected so tests never reach Shopify or Resend.
  - The route: `// public: called by the website's welcome-code popup; checks X-API-Key itself` on line 1; `OPTIONS` and `POST` with the old CORS headers, origins and environment variable names.

**Rules:**
- Same address, methods, request fields, statuses, JSON keys and messages as the old route, for every branch: a missing or wrong key, the rate limit, a bad body, an invalid email, an existing subscriber (with and without a consent change), a new subscriber with and without consent, the discount code failing (`PENDING` stored, no code in the answer), a unique-key race (409), an unexpected failure (500). The same in-memory rate limit numbers.
- The environment variable names the old code reads are reused exactly. Without the Shopify or Resend variables the code behaves as the old one does when those calls fail; it never throws.
- The welcome email goes through Resend directly, once, after the row is saved, only when a real code was made and the person consented. Its subject, sender and HTML are the ones in use today, moved into `welcomeEmail.ts`. A send that fails is logged without the address and does not change the answer.
- The path is added to the public paths so the middleware lets a signed-out call through, by whole segments; a neighbour such as `/api/email-capture/admin/list` stays protected.
- Nothing else of the email system is rebuilt.

- [ ] **Step 1: Read the old code and write the contract down** as a table in the task report: branch, status, body. This table is what the tests assert.
- [ ] **Step 2: Tests first** for `handleSubscribe`, one per row of the table, with fake `deps` and the database module mocked. Expected: FAIL.
- [ ] **Step 3: Implement.** Expected: PASS.
- [ ] **Step 4: The route and the public path**, with `paths.test.ts` cases for the path and its neighbour.
- [ ] **Step 5: `tests/e2e/email-capture.spec.ts`,** signed out: `POST` with no key answers 401 with the route's own JSON (not the middleware's); `OPTIONS` from an allowed origin answers 200 with the CORS headers; `POST /api/email-capture/admin/list` answers the middleware's 401. No spec sends a valid key, so nothing is written and nothing is sent.
- [ ] **Step 6:** The skill file; the architecture skill and `CLAUDE.md` say the endpoint is now served here. `npm run check && npm run build && npm run e2e`. Commit.

---

### Task 11: Carry over the old to-dos and events

**Files:**
- Read first: how the old admin wrote dates: `~/code/admin_squarage/lib/store.ts`, `lib/calendarStore.ts`, `app/api/todos`, `app/api/calendar`
- Create: `src/carryover/todos.ts`, `events.ts` (+ tests), `scripts/carry-over-todos.ts`, `scripts/carry-over-events.ts`, `.claude/skills/carry-over/SKILL.md`

**Interfaces:**
- Consumes: the old `todos`, `subtasks`, `owners`, `calendar_events` (read only); the new `tasks`, `events`; `users`.
- Produces:
  - `todos.ts` (pure): `mapTodo(todo, subtasks, users): { skip: string } | { task: NewTask }`.
  - `events.ts` (pure): `mapEvent(event): { skip: string } | { event: NewEvent }`.
  - Both scripts: no flag prints every row's outcome and the totals and writes nothing; `--apply` writes; running twice adds nothing (`legacy_todo_id` / `legacy_event_id` are unique, insert with `on conflict do nothing`). Neither script ever writes to an old table.

**Rules (measured on the copy: 80 to-dos, 60 completed, 12 `dead`, 27 subtasks, 9 events, none repeating):**
- A to-do with `completed = true` becomes a completed task (`completed_at` = its `updated_at`). One with status `dead` and not completed is skipped, reason "dead". Every other one is an open task, whatever its status says.
- Owner: the `owner` text matched without case to the first word of a user's name. "All", blank or no match is nobody.
- Due day: the UTC calendar date of `due_date` (the old admin stored noon local or midnight UTC; both give the typed date in UTC).
- Notes: the to-do's notes, then, if it has subtasks, a blank line and one line each: `[x] text` or `[ ] text`. Category, priority and status are dropped.
- An event with `all_day`: `start_day` is the studio day of `start_time`, `end_day` the studio day of `end_time` (stored as local midnight to 23:59 the last day). A timed event: studio day and `HH:MM` of each end. `description` becomes notes. The type and reminders are dropped. `recurring_pattern` null or `none` is no repeat; `daily`, `weekly`, `monthly`, `yearly` carry with `recurring_end_date`'s studio day; anything else is skipped with its reason.
- A row the mapper cannot read (end before start, no title) is skipped with a reason, never guessed.

- [ ] **Step 1: Tests first, pure.** To-dos: due `2026-03-05T00:00:00Z` → `2026-03-05`; due `2026-03-05T20:00:00Z` → `2026-03-05`; owner `dylan` matches "Dylan Selden"; owner `All` is nobody; two subtasks fold into the notes in order; a dead open to-do is skipped; status `completed` with `completed = false` is open. Events: all-day `2026-12-19T08:00:00Z` to `2026-12-20T07:59:00Z` is `2026-12-19` to `2026-12-19`; all-day in summer `2026-07-04T07:00:00Z` to `2026-07-06T06:59:00Z` is `2026-07-04` to `2026-07-05`; timed `2026-12-10T17:00:00Z` to `18:00Z` is `2026-12-10` `09:00` to `10:00`. Expected: FAIL, then implement, PASS.
- [ ] **Step 2: The scripts.** Dry run both; paste the totals (not the rows) into the report. Expected for to-dos: 68 carried (60 done, 8 open), 12 skipped. Expected for events: 9 carried. If the numbers differ, say why before applying.
- [ ] **Step 3: Apply to the copy,** then dry run again. Expected: nothing left to add. Open `/tasks`, `/tasks/done` and `/calendar` and confirm the rows read sensibly (the report says what was looked at).
- [ ] **Step 4:** The skill file (how to run both against production at the swap: dry run, Dylan's go, then `--apply`). `npm run check && npm run build && npm run e2e`. Commit.

---

### Task 12 (orchestrator): Final review, push, checkpoint

- [ ] Whole-branch review on the most capable model, one fix wave, one scoped re-check.
- [ ] Push `rebuild`; confirm the Vercel preview builds.
- [ ] Checkpoint with Dylan at `http://127.0.0.1:3100`: Home, the to-do list with his real carried-over to-dos, a project, the calendar, expenses, settings. His notes become changes before stage 3 is planned.
