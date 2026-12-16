---
name: calendar
description: Use when changing the calendar (its month or week view, the event dialog, repeats), showing events on another page (a project, Home), or touching how an event's days are worked out
---

# Calendar

The studio's calendar: events and task due dates together, in a month view and a week view. Mateo mostly reads it for when deliverables are due. There are no colour types (the old admin had them; nobody wanted them). An event may belong to a project; its dialog then lists that project's open tasks.

## Files

```
src/calendar/occurrences.ts  EventRow, CalendarItem, EVENT_REPEATS; occurrencesBetween (a series' repeats in a range),
                             calendarItems (events on each day they cover, tasks due, in a day's order) (pure, client-safe)
src/calendar/range.ts        visibleRange (whole weeks, Monday first), parseCalendarAddress, calendarHref (pure)
src/calendar/queries.ts      listEvents(from, to, viewer, projectId?), getEvent(id, viewer), listCalendarItems(from, to, viewer),
                             listUpcomingEvents({ viewer, projectId?, from, to?, limit? }). Throw with no database
src/calendar/actions.ts      saveEvent, deleteEvent (section calendar)
src/calendar/CalendarView.tsx the header (title, back, forward, Today, Month or Week, New event), MonthGrid or WeekColumns, both dialogs
src/calendar/EventDialog.tsx a whole event (the series): title, All day, days, times, repeat, Until, location, project, notes
src/projects/ProjectEvents.tsx the project page's Events card: each coming event once, opening it on the calendar
src/app/(office)/calendar/page.tsx
src/kit/MonthGrid.tsx, WeekColumns.tsx, calendarParts.tsx   the only place a calendar is styled (the kit skill)
tests/e2e/calendar.spec.ts
```

## Rules

- Events are studio wall-clock days and times, never instants: `start_day`, `end_day` (`Day`), `start_time`, `end_time` (`'HH:MM'`; both null is all day, and the table's check holds them together). Everyone is in Los Angeles. All day arithmetic goes through `src/kit/days.ts`.
- `/calendar?view=month|week&day=YYYY-MM-DD`: month and today by default; a bad value falls back (`parseCalendarAddress`), never throws. `&event=<id>` opens that event at once (the project card's rows link so); closing it drops `event` from the address. Back, forward, Today and the views are links or `router.push`, so history and reload work.
- The page is a server component: it reads today (`todayInStudio()`), the range's events and every open task, and hands plain data to `CalendarView`. The client never works out today from its own clock.
- A day shows all-day events first (and the later days of a timed event, which show no time), then timed events by start, then tasks (quiet). An event over several days shows on each; `continues` marks the days after the first.
- Selecting an event opens `EventDialog`, a task `TaskDialog`, an empty part of a day a new all-day event on it. A month day's "N more" opens that day's week (`onSelectDay(day, 'more')`). New event starts on today when it is shown, else on the day in the address.
- A repeat (daily, weekly, monthly, yearly) is edited as a whole series: no single-occurrence changes. The dialog of a repeating event says "This changes every repeat." Each repeat keeps the event's length; monthly and yearly aim for the first day's day of the month and clamp (Jan 31, Feb 28, Mar 31). `occurrencesBetween` never returns more than 400.
- `saveEvent` refuses a blank title, an end day before the start (`fields.endDay`), an end time before the start time on the same day (`fields.endTime`), a time that is not `HH:MM`, a timed event without both times, an Until before the start (`fields.repeatUntil`), an unknown project (`fields.projectId`). All day stores no times; no repeat stores no Until. Every save sets `updated_at = now()`.
- The event dialog: While anything differs from what it opened with, closing (Escape, the backdrop, the close button, Cancel) does not close: it says "You have unsaved changes." and offers Discard and Save (`useCloseGuard`, `src/lib/useCloseGuard.ts`). Nothing changed, it closes at once. Times count only when not all day and Until only with a repeat, so All day flipped and flipped back is no change. Delete is the kit's `ConfirmButton` ("Delete for good?").
- `deleteEvent` deletes the whole series; one already gone is ok. Both actions call `revalidateOffice()` after the write.
- A project's next date (`listProjects`' `nextDay`, and the project page's line) is the earliest of its open tasks' due days and its events' next days (one under way counts as today). Events that do not repeat are in the SQL; a repeating event's next day comes from `occurrencesBetween` in TypeScript and the open list is re-sorted. `listUpcomingEvents` gives each event once, on its next occurrence.

## Traps

- `EventRow`, `CalendarItem` and `EVENT_REPEATS` live in `occurrences.ts`, client-safe. Client code imports from a `queries.ts` with `import type` only (erased at build, so no database code reaches the browser), and never imports the schema. `EVENT_REPEATS` mirrors the schema's (a test holds them equal).
- **An event in an order's project** (the orders skill): the reads take the `viewer`'s role and, for one that cannot see orders, blank its place and notes in the read itself; `EventRow.orderId` names the order, and `CalendarView` (`canOpenOrders`) does not open it for them, nor a task of an order's. `saveEvent` refuses that role putting an event into an order's project or changing one in it, and `deleteEvent` deleting one ("Not allowed.").
- Never work out a repeat's days in SQL: `occurrencesBetween` is the one rule. `listEvents` fetches every series begun by the range's end and lets it decide.
- The calendar never writes a task. Its task lines open `TaskDialog`, whose actions keep the tasks rules (`updated_at = now()` on every write).
- The e2e spec's events, projects and tasks are titled `E2E calendar: …` and deleted by that prefix after each test (`deleteEventsTitled`, `deleteProjectsNamed`, `deleteTasksTitled` in `tests/e2e/database.ts`).
