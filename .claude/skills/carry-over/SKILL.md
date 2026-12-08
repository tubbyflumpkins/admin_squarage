---
name: carry-over
description: Use when copying the old admin's to-dos and calendar events into the new tasks and events tables (on the copy, or against production at the swap), when undoing that copy, or when changing how an old row is read
---

# Carry-over

The old admin keeps to-dos in `todos` (with `subtasks`, and owner names as text) and events in `calendar_events`. Two scripts copy them, once, into the new `tasks` and `events`, so Dylan, Thomas and Mateo find their real work in the new to-do list and calendar. **The old tables are only read, never written.** They stay as they are until Dylan says to drop them.

## Files

```
src/carryover/todos.ts         mapTodo(todo, subtasks, users): { skip } | { task, ownerNote? } (pure)
src/carryover/events.ts        mapEvent(event): { skip } | { event } (pure)
src/tasks/limits.ts, src/calendar/limits.ts   the forms' limits, shared with the actions; a carried row past them is noted
scripts/carryOver.ts           planTodos, planEvents (each old row's line), runCarryOver(noun, script, args, deps) (unit-tested)
scripts/carryOverDatabase.ts   the reads (old rows, users' id and name, what is already carried) and the one-transaction inserts
scripts/carry-over-todos.ts    the entry: where DATABASE_URL came from (the command or .env.local), the console
scripts/carry-over-events.ts   the same for events
```

## Running it

**`.env.local` is the copy.** A command that is not given production's connection reads `.env.local`, so it reads the copy, whatever you meant. On the copy, a dry run is `npx tsx scripts/carry-over-todos.ts` (and `scripts/carry-over-events.ts`). The copy was carried on 2026-12-08: 80 to-dos, 68 carried (60 done, 8 open), 12 skipped as dead; 9 events carried.

The first line of every run says three things: the database's label, where its connection came from, and whether this run writes. For example `Database: <label>, from .env.local (the copy). Dry run, nothing will be written.` or `Database: <label>, from this command's environment. APPLY: this run writes to it.` Then one line per old row: its old id; the outcome (`carry open`, `carry done`, `carry` for an event, `skip` with its reason, or `already carried`); and for a carried row, the owner's first name or "nobody" and the day or days. A carried row also gets a note when the app's form would refuse to save it unchanged (a title, place or notes over the form's limit); it still carries. No run prints a title, notes, a description or an email. The totals come last.

`--production` goes on **every** production command. With it, a run whose connection came from `.env.local` is refused before anything is read. A run from the command's environment without `--production` prints a caution line.

### Against production, at the swap

Written for an operator in a shell with no terminal to type into. Run each command exactly as shown, filling in only the named placeholders.

**Placeholders.** `<project id>` is the Neon project holding production. `<production branch>` is its production branch's name. Take them from the operator's own notes, or find them with `npx neonctl projects list` and `npx neonctl branches list --project-id <project id>`. They are not in this repo, and the commands always pass `--project-id`, so no `.neon` context file is ever relied on. The Neon CLI must be signed in to the owner's account: `npx neonctl me` shows which.

**The connection.** Every production command, the dry runs included, gets production's `DATABASE_URL` from `npx neonctl connection-string` in a command substitution inside that same command. Nothing is typed, and nothing is echoed. Never echo, log or print that substitution, never assign it to an exported variable, and never write it, its host or its label into a file in this repo. If the CLI fails, the substitution is empty and the script refuses with "DATABASE_URL is missing or cannot be read." Never run `vercel env pull` or `vercel link` here: they overwrite `.env.local`.

1. **Record the three labels**, before anything else:
   - **The copy's**: the label in the first line of a plain run with nothing in the environment, `npx tsx scripts/carry-over-todos.ts | head -1`. That line must say `from .env.local (the copy)`.
   - **Production's expected label**: `npx neonctl branches list --project-id <project id>` gives the production branch's id. `npx neonctl api /projects/<project id>/endpoints | grep -E '"(host|branch_id)"'` lists each compute's host and branch. Take the host whose `branch_id` is that id. Its first label, before the first dot, is production's label.
   - **If production's expected label equals the copy's, stop.** Something is wrong with the notes.
2. **Snapshot.** Create a Neon branch of production just before the run, with no compute and no credentials printed. Without `--no-secrets` this command prints a connection string:

   `npx neonctl branches create --project-id <project id> --parent <production branch> --name before-carry-over-<YYYY-MM-DD> --no-compute --no-secrets`

   Undo with the statements under "Undoing a carry-over" below, not with this branch. Restoring production from it (`npx neonctl branches restore <production branch> before-carry-over-<YYYY-MM-DD> --project-id <project id> --preserve-under-name <name>`) rolls back **every** table to that moment, including labs' and orders written since. That is only for a disaster, and only on the owner's word.
3. **Production dry run**, both scripts:

   `DATABASE_URL="$(npx neonctl connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-todos.ts --production`

   `DATABASE_URL="$(npx neonctl connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-events.ts --production`

   Each first line must say `from this command's environment` and `Dry run`.
4. **Compare the labels.** Stop unless the label both runs printed **equals production's expected label** and **differs from the copy's**.
5. **Read it to the owner.** Give the printed label, both scripts' totals, and any skipped rows or form-limit notes. Wait for the owner's go. Nothing is applied without it.
6. **Apply**, each with the label from step 4 as `<label>`:

   `DATABASE_URL="$(npx neonctl connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-todos.ts --apply --production --host <label>`

   `DATABASE_URL="$(npx neonctl connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/carry-over-events.ts --apply --production --host <label>`

   Each first line must say `APPLY`. A wrong or missing `--host` is refused before anything is read. Each run's inserts are one transaction: all land, or none do.
7. **Compare** each apply's "Added N" with the "to add" number of the dry run the owner approved. If they differ, something changed in between: tell the owner before going on.
8. **Production dry run again**, both scripts, with the commands of step 3. Each must say "Dry run: nothing left to add", and its already-carried count must be the approved dry run's already-carried count plus the apply's "Added N".

**If an apply fails.** It prints `The batch failed`, sometimes with a code, then two lines. They mean the batch is one transaction, so most likely nothing was added; but if the database committed and its answer was lost, all of it was. What to do: run the step 3 dry run. Its `already carried` count shows what landed. If rows are still to add, run the step 6 apply again; it adds only what is missing.

### The old admin until the swap

From the production dry run until the swap, nobody uses the old admin's to-do list or calendar. The owner tells Thomas and Mateo before step 3, and the operator does not start step 3 until the owner says they know. The reason: after the apply, an edit, a completion or a deletion made there is never mirrored into the new tables. A later run picks up only brand-new rows, and the old admin's browsers save their whole state, so an open old tab can also write old values back over the old rows.

If something did change in the old admin after the apply:
- **Before anyone has used the new app's to-dos or calendar:** undo (below), then run the carry-over again.
- **After that:** fix the few rows by hand in the new app. An undo would now throw away work done in the new app.

## The rules

- **To-dos.** `completed = true` is a done task, `completed_at` its old `updated_at`. Status `dead` and not completed is skipped ("dead"). Every other is open, whatever its status says (one says `completed` with `completed = false`: open). No title is skipped. Category, priority and status are dropped.
- **Owner.** The `owner` text, trimmed, matched without case to the **first word** of a user's name. "All", blank or no match is nobody. Two users sharing that first word: nobody, and the line says so. The mapper gets users' id and name only.
- **Due day.** The UTC date of `due_date`. The old admin wrote local noon from its desktop forms (stored 19:00 or 20:00) and midnight UTC from its phone date picker (`new Date('YYYY-MM-DD')`); either way the UTC date is the day that was typed. The old admin itself shows a midnight-UTC row a day early in a Los Angeles browser; the new one shows the typed day.
- **Notes.** The to-do's notes, then, with subtasks, a blank line and one line each, oldest first: `[x] text` or `[ ] text`.
- **Never a repeat.** A carried task has no repeat, no `repeat_of_id` and no project, so it can never be taken for the unedited next copy of a repeating series (the `tasks` skill). It keeps `legacy_todo_id`, `created_at` and `updated_at`.
- **Events.** Stored as instants written from a Los Angeles browser: an all-day event from the studio's 00:00 of its first day to 23:59:59 of its last (an inclusive end). All day: `start_day` and `end_day` are the studio days of the two ends; an all-day row not at those bounds is skipped, never guessed. Timed: the studio day and `HH:MM` of each end. `description` is the notes, `location` kept. The type and reminders are dropped. A repeat `null` or `none` is none; `daily`, `weekly`, `monthly`, `yearly` carry with the studio day of `recurring_end_date` as Until; anything else is skipped with its name. Skipped too, as the table or the app would refuse them: an end before the start (also a wall clock running backwards across the fall-back hour), an Until before the start, unreadable times. No project. It keeps `legacy_event_id`, `created_at` and `updated_at`.

## Running twice

The inserts are `on conflict (legacy_todo_id) do nothing` and `(legacy_event_id)`, and the plan leaves out ids already carried. **A row edited in the old admin after it was carried is not copied again:** the new row is the truth from then on, and the dry run counts it as already carried. A row made in the old admin after a run is carried by the next one.

## Undoing a carry-over

Only the carried rows, by their legacy ids, never by title. Only on the owner's word. Run the two statements together, on the branch you mean (the copy's or production's): in the Neon console's SQL editor, or with `npx neonctl psql <branch> --project-id <project id> -- -c "<the two statements>"` where `psql` is installed. Before and after, the scripts' dry run (with `--production` and the step 3 connection for production) shows the already-carried counts.

```sql
delete from tasks where legacy_todo_id is not null;
delete from events where legacy_event_id is not null;
```

What it loses: every edit and completion made to a carried task or event in the new app since the carry-over (a title, owner, day, notes, a project given, a completion or a reopening). It never touches rows created fresh in the new app.

One exception to watch: a carried task that was given a repeat in the new app and then completed made successors. They are fresh rows, so they stay, still repeating, and their `repeat_of_id` now points at a deleted row. Delete or fix them by hand if the undo is meant to start clean.

Run the scripts again after an undo, and they copy the old tables as they are then.

## Traps

- Read the old zoneless timestamps with `to_char` (as `carryOverDatabase.ts` does): the raw Neon driver parses them in the machine's zone.
- Never `--apply` in a test. `scripts/carryOver.test.ts` stands the database in.
- The e2e specs never touch a carried row: every spec's rows start `E2E <spec>: ` and are deleted by that prefix; Mine shows the E2E user's own tasks only.
