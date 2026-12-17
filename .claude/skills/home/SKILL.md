---
name: home
description: Use when changing Home (its cards or layout), the quick links, or the notes, or when adding a card to Home (stage 3's orders)
---

# Home

The first page everyone sees. The old admin's home was a wall of unrelated cards that each styled themselves; this one is a few calm cards assembled from tools that already exist, so a change on a tool's page shows here too. Everyone sees four (My to-do, Quick links, This week, Notes). Someone who can see orders sees two more, To build and Sales this month.

## Files

```
src/app/(office)/page.tsx  requireSection('home'), every read at once (Promise.all), then PageHeader and the cards
src/home/ThisWeekCard.tsx  today to Sunday: events and tasks due, by day (no hooks; the page renders it)
src/home/ToBuildCard.tsx   the next lines to build: item, customer, due (no hooks; read only)
src/home/SalesMonthCard.tsx this month's revenue as a Stat, its orders the note; the title opens Numbers (no hooks; read only)
src/orders/queries.ts      listToBuild(limit): the first lines of the Schedule still to build or being built; listPaidLines()
src/orders/numbers.ts      monthSales(lines, today): a month's revenue and distinct orders (the orders skill's Numbers)
src/links/queries.ts       listQuickLinks(): every link, in order (order_index, then created_at, id)
src/links/actions.ts       addLink, updateLink, removeLink, moveLink (section home)
src/links/LinksCard.tsx    a grid of LinkTiles, each its site's icon (name on hover, new tab); tile menu Edit, Move earlier, Move later, Remove (asks first); Add link
src/links/siteIcon.ts      siteIconFor(url): the icon address stored for a link's site
src/notes/queries.ts       listNotes(userId): the person's own notes and the ownerless ones, newest edit first
src/notes/actions.ts       addNote, saveNote, deleteNote (section home)
src/notes/NotesCard.tsx    titles; a row opens a Dialog (title, body, Save, Delete); New note
src/kit/LinkTiles.tsx      the tiles, their tooltip and corner menu; LinkIcon the site icon or first letter (the kit skill)
src/tasks/WhoSwitch.tsx    Mine or Everyone in the address, shared with /tasks
tests/e2e/home.spec.ts
```

## Layout

- One `PageHeader` ("Home"), then a three-column grid: My to-do spans two, and the third stacks Quick links, To build and Sales this month (both for someone who can see orders), This week, Notes. (Dylan, 2026-12-17: Quick links at the top, This week where Quick links was.)
- My to-do is the same `TaskList` as `/tasks` with `dense`, `showProject`, `showOwner` on Everyone, grouped; its Add task button (`addDefaults`) opens the task dialog owned to you on Mine, to nobody on Everyone. Its title links to `/tasks` (`?who=everyone` kept) and reads "Everyone's to-do" on Everyone. `WhoSwitch` sits in the card's action and writes `/?who=everyone`.
- **To build** is `listToBuild(5)`: the next five lines of paid orders still to build or being built, by due day, then order number (the Schedule's order). A row is the item ("4 × Mateo chair"), the customer and the due day, in the to-do list's overdue colour once that day is past (`isOverdue`), with a Refunded pill when Stripe refunded its order in full (the line stays: refunds are recorded, not acted on); it opens its order, and the card's title opens the Schedule. Read only: a state is set on the Schedule. Empty: "Nothing to build."
- **Sales this month** is the studio's current month (`todayInStudio`): its revenue (the lines of orders paid this month and not cancelled, shipping and tax left out) as a `Stat` labelled with the month ("December 2026"), the orders as its note ("1 order", "3 orders"). The title opens Numbers. Read only.
- **Only for someone who can see orders, and the page asks first.** `page.tsx` checks `canSee(user.role, 'orders')` before it calls `listToBuild` or `listPaidLines`, so a creator's Home runs no order query at all and draws neither card. Keep the check ahead of the read: a card hidden only when drawn would still have read the orders. `src/app/(office)/page.test.tsx` holds it: for a creator no order query is called.
- This week is `listCalendarItems(today, endOfWeek(today), user.role)`: today to Sunday, never the week's past days. A day with nothing is not drawn (the List drops empty groups). A task due is quiet. An event's row opens it on the calendar's week; a task's opens its day's week. Empty: "Nothing on the calendar this week."

## Quick links

- The table is the old admin's, used in place (the old admin stopped running at the swap, 2026-12-15, and would run again only after a rollback). Rows are written its way: `order_index` counts 0, 1, 2 in the list's order; timestamps are set from here (`timestamp` without a zone). New ids are `crypto.randomUUID()` (the old admin's were `ql_<time>_<random>`; both are opaque strings to either app).
- `addLink` puts the link last (`max(order_index) + 1` in the insert) and stores its site's icon address, as the old admin did: `siteIconFor(url)` (`src/links/siteIcon.ts`, pure) is `https://www.google.com/s2/favicons?domain=<hostname>&sz=64`, the hostname only, null for an address that does not parse. `updateLink` keeps the stored icon while the address stays on the same site (the stored address read through `safeHttpUrl`, so an old one without a scheme still has a site), and stores the new site's icon address for another site. A tile shows nothing but its icon, so every new link needs one. Addresses go through `safeHttpUrl`; anything else is `fields.url`.
- `moveLink` trades places with the neighbour in one statement that writes only the rows whose number changes; only the moved link gets a new `updated_at`. At either end it does nothing (the tile menu leaves out Move earlier on the first and Move later on the last; earlier is `up`, later `down`).
- The card is a grid of tiles (`LinkTiles`), like Arc's pinned tabs, in the stored order: the owner wanted thumbnails, not a list of names. The name shows only as the tile's tooltip and accessible name. Edit, Move and Remove are in the small menu on the tile's corner.
- The tile menu's Remove asks first, in a small dialog ("Remove this link?", Cancel or Remove), as an expense row's Delete does: the list is everyone's. The dialog waits for the action and shows a failure in it; a failed move shows as a toast.
- `removeLink` deletes and closes the gap in one statement (the links after it move up one, as the old admin does). One already gone is ok. So add, move up and remove leave every other link exactly as it was.
- The icon is `LinkIcon`: a stored `favicon_url` is drawn only if it is http or https, with no referrer, and a failed image falls back to the letter. Real stored icons on other sites can answer 404 (labs' does); that is the site's, not the page's.

## Notes

- A note is its writer's. A person sees their own and old notes with no owner; never another person's. `listNotes` takes the session user's id from the page; never an id from the client.
- `addNote({ title })` owns the note to the session user, empty. The New note dialog adds it, then saves the body if there is one; should the second step fail, the form carries on as that note.
- `saveNote` and `deleteNote` read the row's owner first. Saving another person's note is "That note is gone." and writes nothing; deleting it answers ok and deletes nothing, the same as a note that is not there, so no one can tell it exists. The write is held to `user_id = me or user_id is null` too, so a note that changed hands since the read is not written over. Saving an ownerless note does not take it over (`user_id` is never set on save).
- An open note's dialog bears its title ("Note" when the title is blank). While the title or body differs from what is stored, closing (Escape, the backdrop, the close button, Cancel) does not close: the dialog says "You have unsaved changes." and offers Discard and Save. `NotesCard` passes the dialog's `onClose` through the guard (`useGuardedClose` and `useCloseGuard`, `src/lib/useCloseGuard.ts`), as the task, event and expense dialogs do.
- A title is 1 to 200 characters (the longest real one is 40); a body up to 100,000 (the longest is about 15,000).
- Delete is the kit's `ConfirmButton` ("Delete for good?"), as a task's.

## Traps

- **The old admin wrote these tables until the swap (2026-12-15), and would again after a rollback.** Its quick links save is a whole-list sync that deletes every row its open page does not know: a link added here while an old-admin page is open is deleted when that page next saves. And it fills a missing `favicon_url` with a Google favicon address on its next save. Neither breaks this app.
- The quick links and notes on the development copy are the studio's real ones. The e2e spec names its rows `E2E home: …`, deletes them by that prefix (`deleteQuickLinksNamed`, which closes the gap as `removeLink` does, `deleteNotesTitled`, plus tasks and events) after each test, and checks the real links keep their order. Never edit, move or delete a row a spec did not make.
- Moving `WhoSwitch` once broke the running dev server ("Failed to read source code" for the old path) until a signed-in request rebuilt `/tasks`: a moved client component can need that.
