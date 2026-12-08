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
scripts/carry-over-todos.ts    the entry: .env.local, the console
scripts/carry-over-events.ts   the same for events
```

## Running it

**`.env.local` is the copy.** Any command run without production's connection supplied reads `.env.local`, so it checks the copy, not production, whatever you meant. On the copy, the dry run is just `npx tsx scripts/carry-over-todos.ts` (and `-events`). The copy was carried on 2026-12-08: 80 to-dos, 68 carried (60 done, 8 open), 12 skipped as dead; 9 events carried.

The first line of every run says which database it is looking at and whether it writes: `Database: <label>. Dry run, nothing will be written.` or `Database: <label>. APPLY: this run writes to it.` Then one line per old row: the old id, the outcome (`carry open`, `carry done`, `carry` for an event, `skip` with its reason, `already carried`) and, for a carried row, the owner's first name or "nobody", the day or days, and a note if the app's form would refuse to save it unchanged (a title, place or notes over the form's limit; the row still carries). Never a title, notes, a description or an email. Then the totals.

### Against production, at the swap

Every production command below, **the dry runs included**, gets production's `DATABASE_URL` in that one command's environment, taken from a source outside this repo (the owner's password manager, the Neon console) and never echoed or printed. Never type it out on the command line, where shell history keeps it; read it into the variable without echo (for example `read -s`) and pass it to the command. Never write it, its host or its label into a file in this repo. Never run `vercel env pull` or `vercel link` here: they overwrite `.env.local`.

1. **Snapshot.** Make a Neon branch or restore point of production and name it (for example `before-carry-over-<date>`).
2. **Production dry run** of both scripts, each with production's connection.
3. **Read it out.** The operator reads the printed label and both scripts' totals to the owner, and checks the label against **production's** label, not the copy's. A label that begins like the copy's means the command read `.env.local`: stop.
4. **The owner's go.** Nothing is applied without it.
5. **Apply**, each with production's connection: `npx tsx scripts/carry-over-todos.ts --apply --host <that label>`, then the same for events. A wrong or missing label is refused before anything is read. Each run's inserts are one transaction: all land or none.
6. **Compare** each apply's totals and "Added N" with the dry run the owner approved. A difference means something changed in between; say so before going on.
7. **Production dry run again**, with production's connection: it must say "nothing left to add", with the same already-carried counts as the apply added.

If an apply prints "The batch failed", it adds that no row was written unless the answer was lost after the commit. Run the production dry run to see what landed. Running the apply again is safe: a row already carried is never added twice.

### The old admin until the swap

From the production dry run until the swap, nobody uses the old admin's to-do list or calendar. The reason: after the apply, an edit, a completion or a deletion made there is never mirrored into the new tables. A later run picks up only brand-new rows, and the old admin's browsers save their whole state, so an open old tab can also write old values back over the old rows.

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

Only the carried rows, by their legacy ids, never by title:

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
