---
name: carry-over
description: Use when copying the old admin's to-dos, calendar events and sales into the new tasks, events and orders tables (on the copy, or against production at the swap), when undoing that copy, or when changing how an old row is read
---

# Carry-over

The old admin keeps to-dos in `todos` (with `subtasks`, and owner names as text), events in `calendar_events`, and its sales tracker in `sales` (with `sale_subtasks`, `products`, `collections`, `sale_channels`). Three scripts copy them, once, into the new `tasks`, `events` and `orders`, so Dylan, Thomas and Mateo find their real work in the new to-do list and calendar, and the old sales on Orders and Numbers. **The old tables are only read, never written.** They stay as they are until Dylan says to drop them.

## Files

```
src/carryover/todos.ts         mapTodo(todo, subtasks, users): { skip } | { task, ownerNote? } (pure)
src/carryover/events.ts        mapEvent(event): { skip } | { event } (pure)
src/carryover/sales.ts         groupSales, mapSaleGroup(group, { leadDays, buildOwnerId }): { skip } | { order }, paidLinesOf (pure)
src/tasks/limits.ts, src/calendar/limits.ts   the forms' limits, shared with the actions; a carried row past them is noted
scripts/carryOver.ts           planTodos, planEvents, planSales (each old row's line), runCarryOver(noun, script, args, deps) (unit-tested)
scripts/carryOverDatabase.ts   the reads (old rows, users' id and name, two settings, what is already carried) and the one-transaction inserts
scripts/carry-over-todos.ts    the entry: where DATABASE_URL came from (the command or .env.local), the console
scripts/carry-over-events.ts   the same for events
scripts/carry-over-sales.ts    the same for sales
tests/e2e/carry-over-sales.spec.ts   the sales' write path, for real, on the tests' database
```

## Running it

**`.env.local` is the copy.** A command that is not given production's connection reads `.env.local`, so it reads the copy, whatever you meant. On the copy, a dry run is `npx tsx scripts/carry-over-todos.ts` (and `scripts/carry-over-events.ts`, `scripts/carry-over-sales.ts`). The copy was carried on 2026-12-08: 80 to-dos, 68 carried (60 done, 8 open), 12 skipped as dead; 9 events carried. Its sales were carried on 2026-12-10: 22 sales as 20 orders (17 delivered, 2 to make, 1 cancelled), 2 build tasks, $9,270 of revenue.

The first line of every run says three things: the database's label, where its connection came from, and whether this run writes. For example `Database: <label>, from .env.local (the copy). Dry run, nothing will be written.` or `Database: <label>, from this command's environment. APPLY: this run writes to it.` Then one line per old row: its old id; the outcome (`carry open`, `carry done`, `carry` for an event, `skip` with its reason, or `already carried`); and for a carried row, the owner's first name or "nobody" and the day or days. A carried row also gets a note when the app's form would refuse to save it unchanged (a title, place or notes over the form's limit); it still carries. No run prints a title, notes, a description or an email. The totals come last.

**A sale's line** is one order-to-be: its first sale's id; `carry`, `skip` with its reason, or `already carried`; where it stands (delivered, to make, cancelled); its day; each item and its amount (a second item under its own sale's id); and for an open one its build tasks, who they go to and when they are due. **Never the customer's name**, the notes or a subtask's text. The sales' totals are several lines: sales and orders; of what is to add, the lines, where the orders stand and the build tasks; then the revenue by month for every year and in all. That revenue is `numbersFor` (the Numbers page's own sum) over the lines about to be written, so it is what Numbers will show.

**`--owner "<first name>"`** is the sales script's alone. Build tasks go to whoever Settings names (Settings, "Build tasks go to"). While it names nobody and an open sale is still to carry, every run, dry or not, stops and asks for `--owner`. Give a first name only: it is matched like a to-do's owner, without case, to the first word of one user's name, so a full name matches nobody. No match, or two, stops the run before anything is written. An apply stores that person as the setting too. Once Settings names someone, `--owner` is not used, and the totals say so.

A dry run's last line says how to write: `Add --apply --host <label> to write`, and it repeats `--production` and `--owner` when the run had them, so the apply is the dry run's command plus `--apply --host <label>`.

`--production` goes on **every** production run of the three scripts. With it, a run whose connection came from `.env.local` is refused before anything is read. A run from the command's environment without `--production` prints a caution line. (`npm run migrate` has no such flag: the label in its `Database:` line is its only check.)

### Against production, at the swap

**Done on 2026-12-15**: the four migrations applied to production, then 68 to-dos, 9 events and 22 sales (as 20 orders numbered 1 to 20) added, and a second dry run of each found nothing left to add. What follows is the record of how, and the way to do it again after an undo. What the swap still owes is in `docs/swap-checklist.md`.

Written for an operator in a shell with no terminal to type into. Run each command exactly as shown, filling in only the named placeholders. **The nine steps below are the one order of the day**: `docs/swap-checklist.md` refers to them by number and repeats no command.

**Placeholders.** `<project id>` is the Neon project holding production. `<production branch>` is its production branch's name. Take them from the operator's own notes, or find them with `npx neonctl@9.15.5 projects list` and `npx neonctl@9.15.5 branches list --project-id <project id>`. With more than one organization on the account, `projects list` stops and names their ids: run it again with `--org-id <one of them>`. The project id and the branch name are not in this repo, and the commands always pass `--project-id`, so no `.neon` context file is ever relied on. The Neon CLI must be signed in to the owner's account: `npx neonctl@9.15.5 me` shows which. `<first name>`, in the sales commands, is the first name of whoever builds: the owner says who. `<label>` is the database label a step tells you to use, and `<YYYY-MM-DD>` is the day.

**The connection.** Every production command, the dry runs included, gets production's `DATABASE_URL` from `npx neonctl@9.15.5 connection-string` in a command substitution inside that same command. The CLI is pinned to that exact version everywhere it is named (here, the products skill, the swap checklist): it runs with production's credentials in reach, so `npx` never fetches whatever was published last. Move the pin on purpose, after reading the release, in all three places at once. The migrate runner takes the direct connection and the three scripts the pooled one (`--pooled`); each step says why. Nothing is typed, and nothing is echoed. Never echo, log or print that substitution, never assign it to an exported variable, and never write it, its host or its label into a file in this repo. If the CLI fails, the substitution is empty and the script refuses with "DATABASE_URL is missing or cannot be read." Never run `vercel env pull` or `vercel link` here: they overwrite `.env.local`.

1. **Record the three labels**, before anything else:
   - **The copy's**: the label in the first line of a plain run with nothing in the environment, `npx tsx scripts/carry-over-todos.ts | head -1`. That line must say `from .env.local (the copy)`.
   - **Production's expected label**: `npx neonctl@9.15.5 branches list --project-id <project id>` gives the production branch's id (`br-...`). Then this prints, for each compute, a `host` line with only the first label of its host and under it the `branch_id` line of its branch, and nothing else:

     `npx neonctl@9.15.5 api /projects/<project id>/endpoints | sed -nE 's/^ *"(host|branch_id)": "([^."]+).*$/\1 \2/p'`

     Find the `branch_id` line with production's branch id. The `host` line just above it is production's label. Never run that `api` command without the `sed`: its full answer holds every host whole.
   - **If production's expected label equals the copy's, stop.** Something is wrong with the notes.
2. **Snapshot.** Create a Neon branch of production just before the run, with no compute and no credentials printed. Without `--no-secrets` this command prints a connection string:

   `npx neonctl@9.15.5 branches create --project-id <project id> --parent <production branch> --name before-carry-over-<YYYY-MM-DD> --no-compute --no-secrets`

   Undo with the statements under "Undoing a carry-over" below, not with this branch. Restoring production from it (`npx neonctl@9.15.5 branches restore <production branch> before-carry-over-<YYYY-MM-DD> --project-id <project id> --preserve-under-name <name>`) rolls back **every** table to that moment, including labs' and orders written since. That is only for a disaster, and only on the owner's word.
3. **Migrate.** The new tables come before any carry-over: without them the dry runs of step 4 stop on a missing table (`42P01`). This takes the **direct** connection, no `--pooled`: the runner holds one session for each file's transaction. The dry run:

   `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id>)" npm run migrate`

   Its `Database:` line (the first after npm's own two) must name production's expected label from step 1 and say `Dry run`. Stop if it names any other label. The runner has no `--production` flag, so that line is the only thing that says which database this is. If it says "DATABASE_URL is missing or cannot be read." instead, the CLI gave no connection: nothing was read. Read what it prints (the `Pending:` files, and any line about checksums) to the owner and wait for the owner's go. Then apply, with that label as `<label>`:

   `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id>)" npm run migrate -- --apply --host <label>`

   Its `Database:` line must name the same label and say `APPLY`, then comes `Applied: <file>` for each pending file. Each file is one transaction. If one fails it leaves nothing, nothing after it is applied, and the run says so: stop and tell the owner. Then run the dry run once more: it must say `Pending: none`. From here on, never run `npm run db:push` in `~/code/admin_deprecated`, also after a rollback. It would offer to drop the new tables and everything in them.
4. **Production dry run**, all three scripts. These take the **pooled** connection (`--pooled`), as the app does: the scripts read and write over HTTP and hold no session.

   `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-todos.ts --production`

   `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-events.ts --production`

   `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-sales.ts --production --owner "<first name>"`

   Each first line must say `from this command's environment` and `Dry run`. `<first name>` is the first name of whoever builds: ask the owner before this step. Production's Settings names nobody until the sales apply stores that person, so without `--owner` the sales run stops before it prints a plan.
5. **Compare the labels.** Stop unless the label all three runs printed **equals production's expected label** (the one the migrate of step 3 printed too) and **differs from the copy's**.
6. **Read it to the owner.** Give the printed label, all three scripts' totals (for sales: the orders, where they stand, the build tasks with who they go to and their due day, and the revenue by month), and any skipped rows or form-limit notes. Wait for the owner's go. Nothing is applied without it.
7. **Apply**, each with the label from step 5 as `<label>`, on the pooled connection as in step 4:

   `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-todos.ts --apply --production --host <label>`

   `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-events.ts --apply --production --host <label>`

   `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-sales.ts --apply --production --host <label> --owner "<first name>"`

   The sales apply takes the same `--owner` its approved dry run had. Run the sales last, and before anyone makes an order by hand: order numbers are the database's and go up in the order rows are written, so the old sales take the next numbers, in day order. Each first line must say `APPLY`. A wrong or missing `--host` is refused before anything is read. Each run's inserts are one transaction: all land, or none do.
8. **Compare** each apply's "Added N" with the "to add" number of the dry run the owner approved. If they differ, something changed in between: tell the owner before going on.
9. **Production dry run again**, all three scripts, with the commands of step 4. Each must say "Dry run: nothing left to add", and its already-carried count must be the approved dry run's already-carried count plus the apply's "Added N". The sales run now also says `--owner` is not used: no open sale is left to carry.

**If an apply fails.** It prints `The batch failed`, sometimes with a code, then two lines. They mean the batch is one transaction, so most likely nothing was added; but if the database committed and its answer was lost, all of it was. What to do: run the step 4 dry run. Its `already carried` count shows what landed. If rows are still to add, run the step 7 apply again; it adds only what is missing.

**Order numbers after a failed apply or an undo.** An order's number is the database's own count (an identity), and a number once taken is never given back. A sales batch that fails still burns the numbers it reached, so the first carried order may not be number 1. An undo gives none back either: sales carried again take the numbers after the highest one ever given. The owner has two options, and the first only while `orders` holds no row at all (`select count(*) from orders` is 0):
- start the numbers again, with `alter table orders alter column number restart with 1`, run where the undo's statements are run, then carry the sales. Never while `orders` holds a row: the next order would take a number already given and fail.
- leave the gap. Nothing depends on the numbers starting at 1.

On production the other choice is the snapshot restore of step 2, which rolls back every table, labs' included, and is only for a disaster.

**The rehearsal** (the checklist's "Before the day") is steps 1 and 3 to 9 on a throwaway branch of production, its name in place of `<production branch>`. Create it as in step 2, under another name and without `--no-compute` (the runs need a compute); keep `--no-secrets`. Its expected label is its own: found as in step 1, and different from both the copy's and production's. Afterwards: `npx neonctl@9.15.5 branches delete <its name> --project-id <project id>`.

### The old admin until the swap

The swap happened on 2026-12-15: the old admin no longer runs (its code is the branch `deprecated`), so this matters again only after a rollback.

From the production dry run until the swap, nobody uses the old admin's to-do list, calendar or sales tracker. The owner tells Thomas and Mateo before step 4, and the operator does not start step 4 until the owner says they know. The reason: after the apply, an edit, a completion or a deletion made there is never mirrored into the new tables. A later run picks up only brand-new rows, and the old admin's browsers save their whole state, so an open old tab can also write old values back over the old rows.

If something did change in the old admin after the apply:
- **Before anyone has used the new app's to-dos, calendar or orders:** undo (below), then run the carry-over again.
- **After that:** fix the few rows by hand in the new app. An undo would now throw away work done in the new app.

## The rules

- **To-dos.** `completed = true` is a done task, `completed_at` its old `updated_at`. Status `dead` and not completed is skipped ("dead"). Every other is open, whatever its status says (one says `completed` with `completed = false`: open). No title is skipped. Category, priority and status are dropped.
- **Owner.** The `owner` text, trimmed, matched without case to the **first word** of a user's name. "All", blank or no match is nobody. Two users sharing that first word: nobody, and the line says so. The mapper gets users' id and name only.
- **Due day.** The UTC date of `due_date`. The old admin wrote local noon from its desktop forms (stored 19:00 or 20:00) and midnight UTC from its phone date picker (`new Date('YYYY-MM-DD')`); either way the UTC date is the day that was typed. The old admin itself shows a midnight-UTC row a day early in a Los Angeles browser; the new one shows the typed day.
- **Notes.** The to-do's notes, then, with subtasks, a blank line and one line each, oldest first: `[x] text` or `[ ] text`.
- **Never a repeat.** A carried task has no repeat, no `repeat_of_id` and no project, so it can never be taken for the unedited next copy of a repeating series (the `tasks` skill). It keeps `legacy_todo_id`, `created_at` and `updated_at`.
- **Events.** Stored as instants written from a Los Angeles browser: an all-day event from the studio's 00:00 of its first day to 23:59:59 of its last (an inclusive end). All day: `start_day` and `end_day` are the studio days of the two ends; an all-day row not at those bounds is skipped, never guessed. Timed: the studio day and `HH:MM` of each end. `description` is the notes, `location` kept. The type and reminders are dropped. A repeat `null` or `none` is none; `daily`, `weekly`, `monthly`, `yearly` carry with the studio day of `recurring_end_date` as Until; anything else is skipped with its name. Skipped too, as the table or the app would refuse them: an end before the start (also a wall clock running backwards across the fall-back hour), an Until before the start, unreadable times. No project. It keeps `legacy_event_id`, `created_at` and `updated_at`.

- **Sales become orders.** One old row is one item. Rows with the same customer name (trimmed, without case), typed day, status, delivery method and channel are **one order with a line each**, lines in the order they were typed; rows that differ in any of those stay separate orders. Orders are written by typed day, then by when their first row was typed, so their numbers follow the days.
- **The typed day** is the UTC date of `placement_date`, as for a to-do's due day.
- **Status.** `fulfilled`: paid on the typed day (how is not known, so `paid_via` is null), due a lead time later, every line delivered, no tasks. `dead`: not paid, no due day, cancelled at noon UTC of the typed day, lines to build, no tasks; it is never revenue. `in_progress` and `not_started`: paid on the typed day, due a lead time later (the lead time in Settings when the script runs), lines building and to build, **one open build task per line**, made with the line, titled, due, owned and placed as the app's reconcile would make it. Any other status skips the group, naming it.
- **A line.** The product's name, then `, <colour>` when the sale has one (the name its collection gives the sale's hex; the Custom collection names its colours by their hex, so such a line reads "Custom, #000000"). The collection's name, one of it, at the sale's `revenue` (none stored is $0, and the line says so). Each line keeps its sale's id in `legacy_sale_id`; the order keeps its first sale's.
- **The order.** Source `legacy`, the customer's name, no email or address, no shipping or tax, the channel's name or none. Delivery `shipping` stays and `local` is local delivery; anything else skips the group, naming it. Skipped too, never guessed: no name, no product, an unreadable date, an amount an order cannot hold. It keeps the old `created_at`.
- **Its project**, as every order has one, named by the app's own expression from the number the database gives it (`projectNameOf`, `src/orders/statements.ts`). Its notes are the sale's notes. A fulfilled or dead sale's subtasks go under them as `[x] text` or `[ ] text`. An open sale's subtasks become to-dos in the project instead, with nobody and no day, finished if they were (at noon UTC of the typed day).
- **What is written is already what the build-task rule wants** (`planBuildTasks`, the `orders` skill), so the reconcile an order's next write runs finds nothing to do. The spec sends a write through the app at a carried open order and a carried fulfilled one and compares every row. Change the mapper and that rule together.

## Running twice

The inserts are `on conflict (legacy_todo_id) do nothing` and `(legacy_event_id)`, and the plan leaves out ids already carried. A sale group whose first sale's id is already an order's `legacy_sale_id` is left alone, and every statement of an order writes only beside the row the one before it made, so an order carried meanwhile adds nothing, not even a project. A sale typed into an already carried group afterwards is not added to that order: its line says which sale, to add by hand. **A row edited in the old admin after it was carried is not copied again:** the new row is the truth from then on, and the dry run counts it as already carried. A row made in the old admin after a run is carried by the next one. A carried order deleted in the new app is carried again by a later run.

## Undoing a carry-over

Only the carried rows, by their legacy ids, never by title or name. Only on the owner's word. Run the statements together, in this order, on the branch you mean (the copy's or production's): in the Neon console's SQL editor, or with `npx neonctl@9.15.5 psql <branch> --project-id <project id> -- -c "<the statements>"` where `psql` is installed. Before and after, the scripts' dry run (with `--production` and the step 4 connection for production) shows the already-carried counts.

To-dos and events:

```sql
delete from tasks where legacy_todo_id is not null;
delete from events where legacy_event_id is not null;
```

What the to-dos' and events' undo loses: every edit and completion made to a carried task or event in the new app since the carry-over (a title, owner, day, notes, a project given, a completion or a reopening). It never touches rows created fresh in the new app.

One exception to watch: a carried task that was given a repeat in the new app and then completed made successors. They are fresh rows, so they stay, still repeating, and their `repeat_of_id` now points at a deleted row. Delete or fix them by hand if the undo is meant to start clean.

Sales: the tasks in the carried orders' projects, then their lines, then the orders and the projects they owned. The last two are one statement, because once an order is gone nothing says which project was its.

```sql
delete from tasks where project_id in (select project_id from orders where legacy_sale_id is not null);
delete from order_items where order_id in (select id from orders where legacy_sale_id is not null);
with gone as (delete from orders where legacy_sale_id is not null returning project_id)
delete from projects where id in (select project_id from gone);
```

What the sales' undo loses: everything done to a carried order in the new app since (a line's state, a build task ticked, a to-do, a link or notes added to its project, the customer's details, a due day moved). An event put in such a project stays, in no project. It never touches an order made in the new app. Two things it does not put back: the build owner an apply stored with `--owner` stays in Settings, and **order numbers are never reused**, so sales carried again take new numbers after the highest one ever given ("Order numbers after a failed apply or an undo", above, has the owner's two options). The spec runs these three statements, read out of this file, on the tests' database.

Run the scripts again after an undo, and they copy the old tables as they are then.

## Traps

- Read the old zoneless timestamps with `to_char` (as `carryOverDatabase.ts` does): the raw Neon driver parses them in the machine's zone.
- Never `--apply` in a unit test. `scripts/carryOver.test.ts` stands the database in. The one real apply in a test is `tests/e2e/carry-over-sales.spec.ts`, on the tests' database only, with invented old rows under ids starting `e2e-sale-` (the one place a test writes an old table) and its plan cut down to them: that database holds a copy of the real sales, which a test must never carry.
- `scripts/carryOverDatabase.ts` takes its connection from the caller and must never import the app's client (`@/db`) or a `server-only` file: in the spec that client would be the copy. That is why it reads the two settings itself, through `src/settings/values.ts`.
- Never print a customer's name. A sale's `name` is one. Lines and reports name a sale by id, item, day and amount.
- The e2e specs never touch a carried row: every spec's rows start `E2E <spec>: ` and are deleted by that prefix; Mine shows the E2E user's own tasks only.
