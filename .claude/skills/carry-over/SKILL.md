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
scripts/carryOver.ts           planTodos, planEvents (each old row's line), runCarryOver(noun, script, args, deps) (unit-tested)
scripts/carryOverDatabase.ts   the reads (old rows, users' id and name, what is already carried) and the one-transaction inserts
scripts/carry-over-todos.ts    the entry: .env.local, the console
scripts/carry-over-events.ts   the same for events
```

## Running it

1. Dry run: `npx tsx scripts/carry-over-todos.ts`, then `npx tsx scripts/carry-over-events.ts`. Each prints the database's host label first (check it is the one you mean), then one line per old row: its old id, the outcome (`carry open`, `carry done`, `carry` for an event, `skip` with its reason, `already carried`) and, for a carried row, the owner's first name or "nobody" and the day or days. Never a title, notes, a description or an email. Then the totals.
2. Show the totals to Dylan and wait for his go. At the swap, against production: point `DATABASE_URL` at production in the shell for that one command (never by editing `.env.local`), after a Neon snapshot.
3. `--apply --host <label>`, the label the dry run printed. Any other label, or none, is refused before anything is read. Every insert of a run goes in one transaction (the Neon HTTP driver's `sql.transaction`): a failure adds nothing.
4. Dry run again: it must say "nothing left to add" and count every carried row as already carried.

On the copy (2026-12-08): 80 to-dos, 68 carried (60 done, 8 open), 12 skipped as dead; 9 events carried. Production will have moved on by the swap; read its own totals.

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

What that loses: every change made in the new app to a carried task or event since (edits, completions, reopenings, a project given), and any carried task's repeat set in the new app with its successors still pointing at it (`repeat_of_id`; they stay, as plain tasks). Rows made fresh in the new app are untouched. Running the scripts again then copies the old tables as they are now.

## Traps

- Read the old zoneless timestamps with `to_char` (as `carryOverDatabase.ts` does): the raw Neon driver parses them in the machine's zone.
- Never `--apply` in a test. `scripts/carryOver.test.ts` stands the database in.
- The e2e specs never touch a carried row: every spec's rows start `E2E <spec>: ` and are deleted by that prefix; Mine shows the E2E user's own tasks only.
