---
name: tasks
description: Use when changing the to-do list, showing tasks on another page (Home, a project, the calendar), or touching how a task is completed, repeated or reopened
---

# Tasks

The studio's to-do list, and the reason for the rebuild: the old one felt like a spreadsheet. A task has a title, one owner (or nobody), one due day (or none), notes, optionally a project, optionally a repeat. **Nothing else, ever**: no category, colour, priority or status. It must feel light: Add task opens the task dialog with the place's owner and project set, one click checks off, the row gone at once. (A one-line Enter box was here until 2026-12-17; Dylan replaced it: he wanted to set the owner, day, project and notes as he adds, and to see where the task landed.)

## Files

```
src/tasks/groups.ts      TaskRow (what every list reads; orderId and buildItemId say whose it is); groupTasks: Overdue, Today, This week, Later, No date (pure)
src/tasks/repeat.ts      Repeat, REPEATS, REPEAT_LABELS, anchorDayOf, anchorAfterSave, nextDueDay (pure)
src/tasks/queries.ts     listOpenTasks({ viewer, ownerId?, projectId? }), listDoneTasks({ viewer, projectId?, limit? }) newest first (200),
                         countDoneTasks(projectId?), listPeople() (every user, by name). Throw with no database
src/tasks/actions.ts     addTask, updateTask, completeTask, reopenTask, deleteTask (section home)
src/tasks/TaskList.tsx   the List, grouped by default, CheckCircle in leading; a row opens TaskDialog; with addDefaults, Add task above it
src/tasks/TaskDialog.tsx the whole task in a Dialog: title, owner, due, repeat, project, notes; Save, Delete.
                         NewTaskDialog: the same form empty ("New task"), the place's owner and project set, Save adds
src/tasks/WhoSwitch.tsx  Mine or Everyone in the address (?who=everyone), for /tasks and Home (`path`)
src/projects/queries.ts  listProjectNames(): open projects by name, for the project picker
src/app/(office)/tasks/page.tsx, done/page.tsx
tests/e2e/tasks.spec.ts
```

## Using them elsewhere

`TaskList` and `TaskDialog` are reused on Home, project pages, an order's page and the calendar; their props are a contract.

- `TaskList`: `rows`, `today`, `people`, `projects`, `canOpenOrders` (an order's task links its label and opens its dialog only when true; otherwise its row is plain but its circle still ticks), `showOwner?`, `showProject?`, `dense?`, `grouped?` (default true), `empty: { title, hint? }`, `addDefaults?: { ownerId?, projectId?, projectName? }` (an Add task button above the list, sm when dense; it opens `NewTaskDialog` with these set). It holds its own dialogs.
- After an add: a toast "Task added."; once the refreshed rows hold the new id, that row is the List's `markedKey` (a soft green tint) for 4 seconds and scrolled into view (`block: 'nearest'`). A task saved for another owner on Mine, or another project on a project's page, is not on this list: the toast says where it went ("Task added for Mateo.", "Task added with no owner.", "Task added to Pop-up.") and nothing is marked. A row whose `completedAt` is set shows a checked circle that reopens it (the Done view).
- `TaskDialog`: `task: TaskRow | null` (open while set), `people`, `projects`, `onClose`. A task's own owner or project is kept in the pickers even when the list lacks it (a closed project).
- `NewTaskDialog`: `open`, `defaults: { ownerId?, projectId?, projectName? }` (the Project field names the default project by `projectName`, else the list's name, else "This project": a done project or an order's is in no open list; a page that knows the name passes it, as the project page does through `ProjectTasks`' `projectName`), `people`, `projects`, `onClose`, `onAdded({ id, ownerId, projectId })`. No Delete. `addTask` takes everything the dialog has (title, owner, due day, project, notes, repeat; a repeat needs a due day and stores its anchor).
- They need the office layout's `ToastProvider` above them.

## Rules

- **A task in an order's project** (the orders skill): `listOpenTasks` and `listDoneTasks` take the `viewer`'s role and, for one that cannot see orders, blank such a task's notes in the read itself. That role may tick it and reopen it, nothing else: `addTask` into the project, and `updateTask` or `deleteTask` on a task in it (or moved into it), say "Not allowed.".
- **A build task** is the task an order's line points at (`order_items.task_id`); `TaskRow.buildItemId` names the line, null for every other task. The order makes it, retitles it, moves its due day and removes it (the orders skill). From here: `deleteTask` refuses it ("This is an order's build task. Mark the item From stock on the order.", and the delete's own `WHERE` checks no line points at it); `updateTask` saves its title, owner, due day and notes but keeps its project and repeat as stored, whatever is sent. Ticking or reopening it moves its line's state in the same statement (below). `TaskDialog` says "Build task for <order label>" and shows no Repeat, Project or Delete.

- `/tasks` and `/tasks/done` use section `home`, as do all five actions; they are not in the bar (Home links them). Mine is the default, Everyone is `?who=everyone`; on Mine Add task starts with you as the owner, on Everyone with nobody. `/tasks/done?project=<id>` narrows Done to one project.
- Every action that writes calls `revalidateOffice()` (`src/lib/revalidate.ts`: every office page, the one it was called from refreshed). That refresh is what brings a successor onto the page.
- An owner must be a real user and a project a real project (`fields.ownerId`, `fields.projectId`).
- A repeat needs a due day (`fields.dueDay`). Setting one stores the due day's day of the month as `repeat_anchor_day`; monthly, quarterly and yearly aim for it and clamp to the month (Jan 31, Feb 28, Mar 31). A save keeps the stored anchor while the repeat stays and the due day is unchanged (`anchorAfterSave`), so the Feb 28 copy saved for a typo still aims for the 31st; a repeat newly set or a day moved takes the new day; no repeat, no anchor.
- The dialog's Delete is the kit's `ConfirmButton` ("Delete for good?"); Escape, pressing elsewhere or four seconds puts it back. The unsaved-changes check compares against the task as the dialog opened, not the row the page holds now.
- The dialog: While anything differs from what it opened with, closing (Escape, the backdrop, the close button, Cancel) does not close: it says "You have unsaved changes." and offers Discard and Save (`useCloseGuard`, `src/lib/useCloseGuard.ts`). Nothing changed, it closes at once.
- A checked row leaves at once and comes back with a danger toast if the action fails.

## Completing and reopening: one statement each, behind the order's lock

The Neon HTTP driver (`src/db/index.ts`) has no interactive transactions (`db.transaction` throws on it), and one SQL statement is atomic. So:

- `completeTask` reads the task, works out the next due day in TypeScript (`nextDueDay`, the one place that rule lives), then runs one statement: a CTE that updates the row `where completed_at is null` **and** its due day, repeat and anchor are still what was read, returning it, and an insert of the successor `select … from` that returned row. No row back means it was done already, or changed under it: it reads again (three tries). Two racing completions: the second update waits on the row lock, then finds `completed_at` set, returns nothing and inserts nothing. A task already done returns ok and still revalidates, so a second tab shows the successor. The insert is also skipped while an open task with `repeat_of_id` = this one exists (a `not exists` in the same statement): a task reopened while its edited copy stayed, then completed again, never leaves two open copies.
- The successor copies title, owner, notes, project, repeat and anchor; `repeat_of_id` is the completed task. `created_at = updated_at` on it (both `now()` of one statement); `updateTask` sets `updated_at = now()`, so any save marks it edited.
- `reopenTask` is one statement too: it clears `completed_at` and deletes the successor that row made only if it is still open and unedited (`updated_at = created_at`).
- Never split these into separate queries, and never compute the next day in SQL: keep `nextDueDay` the only rule.
- **Each is sent as one transaction of two statements: the order's lock, then the statement above.** The lock (`lockOrderOfTask`, in the orders' `statements.ts`) takes the row of the order whose line points at the task, the same lock every order write takes first. A task no line points at finds no order: no row, no lock, and the statement runs exactly as it did alone. Never put a statement before the lock, and never lock a task or a line first: the order side locks the order, then lines and tasks, and two writers that agree on that cannot deadlock.
- **A build task takes its line with it** (the orders skill has the rule, `stateAfterTask`): ticked, a line still to build or being built becomes ready; reopened, the line is building again, and the task takes the line's title and the order's due day as they are now (a plain task keeps its own). Both are a CTE of the same statement, so the task and the line never disagree.
- **What is refused for a build task** (`buildTaskProblem` in the orders' rules, and the write's own `WHERE`): ticking or reopening one whose order is cancelled ("This order is cancelled.") or not paid ("This order is not paid yet."), and reopening a finished one whose line is from stock ("This item is from stock. It has no build task."). `completeTask` reads the order with the task (one read, two left joins) and says it before writing. `reopenTask` still reads nothing first: its statement hands back what it found behind the lock, and the refusal is worded from that. Reopening a task already open, or gone, is ok as before.

## Traps

- `TaskRow` is in `groups.ts`, `Repeat` in `repeat.ts`: both client-safe. Client code imports from a `queries.ts` with `import type` only (erased at build, so no database code reaches the browser), and never imports the schema; `REPEATS` mirrors the schema's `TASK_REPEATS` (a test holds them equal).
- **Every write to a task sets `updated_at = now()`.** Reopening deletes the successor only while `updated_at = created_at`, so a write that skips it makes an edited copy look unedited, and it is lost. Project pages, the calendar and any later writer keep to this.
- The e2e spec's tasks are titled `E2E tasks: …` and deleted by that prefix after each test, pass or fail (`deleteTasksTitled` in `tests/e2e/database.ts`). Another spec uses its own prefix.
- `listPeople` lists every user, the E2E users too while a run is going.
