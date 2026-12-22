---
name: projects
description: Use when changing projects (the list, a project's page, its links or notes), showing a project's cards on another page (no page does today: since the orders redesign an order's page shows no Links, Notes or to-do list, and an order's project page opens the order), or deleting or closing a project
---

# Projects

A project is something the studio is working toward: a pop-up, a product launch, and from stage 3 an order. Its page gathers its to-dos, its coming calendar events, its links and its notes. A project is open or done; nothing else.

## Files

```
src/projects/queries.ts        listProjects('open' | 'done'), getProject(id) (links in order, orderId; null if none),
                               listProjectNames() (open, by name, for pickers). Orders' projects left out of both lists.
                               Throw with no database
src/projects/actions.ts        createProject, renameProject, saveProjectNotes, setProjectDone, deleteProject,
                               addProjectLink, updateProjectLink, removeProjectLink (section projects)
src/projects/ProjectTasks.tsx  the To-do card: TaskList with Add task (the project set; owner, no project column, flat), "Done (n)"
src/projects/ProjectLinks.tsx  the Links card: Add link, each row's menu Edit and Remove, a dialog for one link
src/projects/ProjectNotes.tsx  the Notes card: one multi-line field and Save
src/projects/ProjectEvents.tsx the Events card: each coming event once, its row opening it on the calendar (the calendar skill)
src/projects/ProjectActions.tsx the page's menu: Rename, Mark done or Reopen, Delete (asks first); deletionNote
src/projects/NewProject.tsx    the list's primary button: one field, then on to the new project
src/projects/ProjectsView.tsx  the Open and Done pages' header and tabs, shared; Open draws ProjectCards, Done a compact List (done day, "N left")
src/projects/cards.ts          projectCards(projects, openTasks, upcomingEvents, today): each card's next 3 events and next 3 open tasks (pure)
src/projects/ProjectCards.tsx  the Open page's cards (kit LinkCard): 3 across on a desktop, 2 on a tablet, 1 on a phone
src/app/(office)/projects/page.tsx, done/page.tsx, [id]/page.tsx
tests/e2e/projects.spec.ts
```

## Using the cards elsewhere

The cards are separate so a second page can lay out the same ones with more on top (an order's page did in stage 3; since the orders redesign it shows no Links, Notes or to-do list, and an order's project page opens the order, so the project page is their only user). Their props are a contract:

- `ProjectTasks`: `projectId`, `rows` (`listOpenTasks({ viewer, projectId })`), `doneCount` (`countDoneTasks(projectId)`), `today`, `people`, `projects`, `canOpenOrders` (`canSee(user.role, 'orders')`). No hooks: a server page renders it.
- `ProjectLinks`: `projectId`, `links` (from `getProject`). `ProjectNotes`: `projectId`, `notes`. `ProjectEvents`: `rows` (`listUpcomingEvents({ viewer, projectId, from: today, limit: 5 })`), `today`.
- `ProjectActions`: `project: { id, name, done }`, `taskCount` (open and done), `linkCount`, read by the page as it renders, so the Delete dialog's counts need no extra query.
- They need the office layout's `ToastProvider` above them.

## Rules

- **An order's project is the order's** (the orders skill): off the lists and pickers, `/projects/<id>` redirects to the order (or is not found for a creator), and rename, done and delete refuse it for everyone ("This belongs to an order."); its notes and links refuse a role that cannot see orders ("Not allowed."). Every one of those checks is `orderProjectAccess` (`src/orders/projectAccess.ts`).

- Pages use section `projects`, and so do all eight actions; a creator may do everything here but write into an order's project.
- The next date on the list and the page is the earliest of the project's open tasks' due days (overdue ones included) and its events' next days (one under way counts as today). `listProjects` has the tasks and the events that do not repeat in SQL, and adds repeating events' next days in TypeScript (`occurrencesBetween`), re-sorting the open list; the page takes the earlier of its first task and first upcoming event. Open projects sort by it (none last), then by name (`localeCompare`) among equal days, including a day that came from a repeating event; done ones newest first.
- A link's address is stored only through `safeHttpUrl`; anything else returns `fields.url`, "Use a web address that starts with http or https." Links render as `TextLink external`: a new tab, `rel="noopener noreferrer"`.
- Removing a link already gone returns ok, on purpose: the person wanted it gone, and it is. The other link and project actions say "That link is gone." / "That project is gone."
- A link's label and address are drawn by `TextLink external`, which runs `safeHttpUrl` again as it renders: a row stored any other way (a carry-over, a hand edit) with a `javascript:` address shows its label with no link.
- **The Open page is cards** (Dylan, 2026-12-17: few projects, so not a list like the to-do). Each `LinkCard` is one link to the project: "Coming up", its next three events (`listUpcomingEvents` for every project, read once, each once on its next day, with its time), then "N to-dos" and the next three open tasks by due day with the owner's first name, an overdue one red and written "Overdue, Dec 10". Due days are shown with the to-dos, not repeated among the events. Neither: "Nothing coming up." The page reads `listProjects('open')`, `listOpenTasks({ viewer })` and `listUpcomingEvents({ viewer, from: today })` at once and sorts them out in `projectCards`; the cards keep the list's order (next date, then name). An order's project is never listed, so a card never shows an order. Done stays a compact List.
- Row and page menus use `Menu` with no `trigger` (the kit's round more icon).
- Notes are saved whole with the button (busy while saving, pressable once changed). Leaving with unsaved notes is not guarded.
- Marking done sets `done_at` only. Its tasks stay as they are, open ones included, and a done project drops out of the task pickers (`listProjectNames`); `TaskDialog` keeps a task's own project in its picker.
- Delete asks first, in a dialog that says what goes ("Its 4 tasks and 2 links go with it. Calendar events stay."; one is "goes", none is not mentioned). The foreign keys do the work in one statement: `tasks` and `project_links` cascade, `events.project_id` is set null. An unknown id is `notFound()` on the page and ok false from the actions.
- Every write (the project, its notes, its links) calls `revalidateOffice()`, so the lists, its page and every task picker show it at once.

## Traps

- In a drizzle `sql` subquery inside a one-table select, `${projects.id}` renders as a bare `"id"`, which inside `from tasks t` is the task's id. Write `projects.id` out, as `listProjects` does.
- These actions never write a task. A future one that does sets `updated_at = now()` (the `tasks` skill says why).
- The e2e spec's projects and tasks are named `E2E projects: …` and deleted by that prefix after each test (`deleteProjectsNamed`, then `deleteTasksTitled`, in `tests/e2e/database.ts`).
- An office page streams in behind `loading.tsx`, so a `notFound()` answers 200: a spec checks the page's "Page not found" heading, not the status.
