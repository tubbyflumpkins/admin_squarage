---
name: orders
description: Use when changing orders (the list, an order's page, its customer, lines or money), marking one paid or not, its due day, cancelling it, its build tasks, an order's project, how an order is made or deleted, or anything that shows an order's label to someone else
---

# Orders

One list for every sale, whatever its source (`manual` now; `legacy`, `stripe` and `custom_link` later in stage 3 and stage 5). Admins only: the pages call `requireSection('orders')` (a creator lands on Home), every action `requireSectionForAction('orders')`. An order is paid by hand here (Stripe pays it in stage 5). The Schedule and Numbers come later in stage 3; their tabs are empty pages until then.

## What an order is

A number (the database's), a customer (name, email, delivery, address, where it came from), its lines (title, collection, quantity, price each, from stock, a state), shipping and tax, the day it was placed, and once paid the day it was paid, how, and when it is due. And **its own project**, from the moment it is made: the order page is a project page (to-dos, links, notes) with the customer, the items and the money on top.

## Files

```
src/orders/order.ts        Order, OrderItem, OrderSummary, OrderStatus; the source, delivery, paid-via and item-state lists
                           (mirroring the schema's; a test holds them equal); COLLECTIONS, CHANNELS, DELIVERY_LABELS;
                           orderLabel, itemsLine (pure, client-safe)
src/orders/money.ts        MAX_ORDER_CENTS, lineCents, totalsOf (pure)
src/orders/rules.ts        orderStatus, dueDayFor, listDayOf, groupOrders, STATUS_LABELS, STATUS_TONES; HAND_PAID_VIAS,
                           PAID_VIA_LABELS, paidLine, unpayProblem, dueDayProblem, stateAfterStock (pure)
src/orders/buildTasks.ts   planBuildTasks: which lines get a build task and which lose one; buildTaskTitle (pure)
src/orders/statements.ts   the SQL of every write that can change the build tasks: orderWrite (lockOrder, the write,
                           reconcileBuildTasks), payOrder, unpayOrder, cancelOrderRow, setDueDay, addLine, saveLine, removeLine
src/orders/queries.ts      listOrders (OrderSummary, in no order: groupOrders sorts), getOrder (null if none),
                           getBuildOrder (by order or by line: what an action reads to word a refusal)
src/orders/actions.ts      createOrder, saveOrderDetails, saveOrderMoney, addOrderItem, updateOrderItem, removeOrderItem,
                           markOrderPaid, markOrderUnpaid, setOrderDueDay, cancelOrder, deleteOrder
src/orders/projectAccess.ts orderProjectAccess: the one check the project and task actions make for an order's project
src/orders/OrdersHeader.tsx the three pages' header (New order) and tabs: Orders, Schedule, Numbers
src/orders/NewOrderButton.tsx the primary button: the customer's name, then on to the order
src/orders/OrderList.tsx   the List, grouped; a row opens the order
src/orders/CustomerCard.tsx, ItemsCard.tsx, ItemDialog.tsx, MoneyCard.tsx, PaidDialog.tsx, OrderActions.tsx   the order page's parts
src/app/(office)/orders/page.tsx, [id]/page.tsx, schedule/page.tsx, numbers/page.tsx
tests/e2e/orders.spec.ts
```

## Rules

- **The number is the database's** (`orders.number`, an identity): never insert it. `createOrder` writes the project with an empty placeholder name, the order, then the project's name from the order's row, in one `db.batch` (the Neon HTTP driver's `sql.transaction`), so the placeholder is never seen. The name is written in SQL (`'Order ' || number || ' · ' || customer_name`, in `createOrder` and `saveOrderDetails` through `projectNameOf`), the same as `orderLabel` in TypeScript: change both together (the browser spec compares them, and its own `makeOrder` names the project with `orderLabel`).
- **The project is the order's.** Its name is always `orderLabel(number, customerName)`: `saveOrderDetails` rewrites it in the same statement as the customer's name. `listProjects` and `listProjectNames` leave it out (it is on no list and in no picker). `getProject` carries `orderId`; `/projects/<its id>` redirects to the order for someone who can see orders and is not found for anyone else. `renameProject`, `setProjectDone` and `deleteProject` refuse it for everyone ("This belongs to an order."). Its notes and links, and `addTask` into it (or `updateTask` moving a task into it), are refused for a role that cannot see orders ("Not allowed."), and so is saving or deleting a task already in it: of a build task given to them, they tick it and reopen it, nothing else. All of these ask `orderProjectAccess(projectId, role)`, once; it is read before the write, which holds because a project never becomes or stops being an order's.
- **What a creator sees of an order**: of a task in its project, the title, the label as plain text, the owner, the due day and the tick; of an event in it, the title and the time. Nothing else. The whole rule is `src/orders/projectAccess.ts`:
  - reads: `hiddenInOrderProject(column, projectIdColumn, role)` blanks a typed column in the read itself for a role that cannot see orders. `listOpenTasks`/`listDoneTasks` (notes) and `listEvents`/`getEvent` (notes, location) take the viewer's role, required, so no page can forget it. `TaskRow.orderId` and `EventRow.orderId` name the order.
  - the page: `TaskList` and `CalendarView` take `canOpenOrders` (pages pass `canSee(user.role, 'orders')`). Without it, the label is plain text and such a row or calendar line opens nothing (the `List`'s `canSelect`); the tick still works.
  - writes: `orderProjectAccess` and `mayWriteInProject`. A creator may tick and reopen a task there (`completeTask`, `reopenTask` ask nothing), and nothing else: `addTask` into it, `updateTask` and `deleteTask` on a task in it (or moved into it), the project's notes and links, `saveEvent` putting an event in it or changing one there, and `deleteEvent` on one, all say "Not allowed.".
- **Money** is integer cents, never negative. A line's total is quantity times price each; the total adds shipping and tax. `saveOrderMoney`, `addOrderItem` and `updateOrderItem` refuse a result past `MAX_ORDER_CENTS` ($9,999,999.99), "That is more than an order can hold.", with the check in the write's own `WHERE` (summed as bigint); a write that changed nothing reads once to tell "gone" from "too much".
- **Limits**: customer name 1 to 200, email empty or a real one up to 320, address up to 2,000, came from up to 100, item 1 to 300, collection up to 100, quantity 1 to 999. Delivery is one of `DELIVERIES`. Came from and collection are plain names picked from `CHANNELS` and `COLLECTIONS`; a stored value the list lacks stays choosable (old orders).
- **Status**: cancelled first, then unpaid, then delivered only when there is a line and every line is delivered; otherwise to make. The list groups Unpaid, To make, Delivered, Cancelled; the first two oldest first, the others newest first, by the day that matters (placed; due for to make; paid for delivered).
- **Delete** only while not paid ("A paid order cannot be deleted. Cancel it instead."; one marked not paid after all can be). One transaction: the order (its lines cascade), then its project (its tasks and links cascade) only if no order points at it. Paid in the meantime, nothing goes.
- A new line goes last (`position`), quantity 1, no collection. Removing a line already gone is ok.

## Paid, and build tasks

- **Mark paid** (`markOrderPaid({ id, paidDay, paidVia })`, the Money card's primary button on an unpaid order): the day is today or before, how is one of `HAND_PAID_VIAS` (Shopify, cash, transfer, other; `stripe` is the webhook's in stage 5). Refused with no lines ("Add an item first."), cancelled, or paid already. The due day is the paid day plus the lead time (`dueDayFor`, `getLeadTimeDays`).
- **A build task** is an ordinary task in the order's project that a line points at (`order_items.task_id`): titled `buildTaskTitle` ("Build Chuck, Green", "Build 4 × Mateo chair"), due on the order's due day, owned by whoever Settings says build tasks go to (or nobody). **`planBuildTasks` is the one rule** for which lines have one: a line gets one when the order is paid and not cancelled and the line is not from stock, has none, and is `to_build` or `building`; a line loses its **open** one when the order is not paid, or cancelled, or the line is from stock. A finished task is never removed. Removing one is deleting the task row (the line's `task_id` clears by its foreign key).
- **Every write that can change the build tasks is one transaction, `orderWrite`** (`statements.ts`, run by `writeOrder` in the actions): the order's row locked (`lockOrder`), the action's own guarded statement, then **the reconcile** (`reconcileBuildTasks`). That is every line action on any order, paying, not paid after all, cancel and the due day. Writes to one order run one after another, and each statement sees the rows as the one before left them.
- **The reconcile is `planBuildTasks` in SQL, from the rows as they are**: every open build task goes whose line is from stock or whose order is unpaid or cancelled; every line to make with no task is pointed at a new task (its id made in SQL), and the task is inserted only from a row that claim took, titled from the line as stored then (`buildTaskTitle` in SQL), due on the order's day, owned by the build owner the action read. Run again it changes nothing. The spec feeds every line shape on an order unpaid, paid and cancelled through it on the tests' database and compares with `planBuildTasks`, titles included: change the rule in both and that test says so.
- **Nothing read before the transaction decides what it writes.** The Neon HTTP driver has no interactive transactions, so an action's read (`getBuildOrder`) can be stale by the time its batch runs. It only words a refusal and finds a line's order. Never plan a write from it, and never add a writer that skips `orderWrite`: a stale plan that plans too little leaves a paid line with no build task, which the Schedule would not show.
- **`payOrder` is one statement** that takes the order only `where paid_day is null and cancelled_at is null` and it has a line; a from-stock line becomes ready only `from` the row it returned. A second call takes no row (the spec sends two at once, through the action and as the bare transaction). `writeOrder` refreshes the pages as soon as the transaction commits, so no answer after it can leave a paid order on a stale page.
- **From stock**: turned on, a `to_build` or `building` line becomes `ready` and its open build task goes; turned off, a `ready` line goes back to `to_build` and gets a new one, unless its build task is finished (then it stays ready). The rule is `stateAfterStock`, written again in SQL in `saveLine` from the stored row: change both together. Paying makes a from-stock line `ready` too. Nothing else changes a line's state yet (the Schedule will).
- **A line on a paid order**: added, it gets its build task in the same transaction; its title or quantity changed, its open build task is retitled in the same statement, decided from the stored row (a title typed on the task is overwritten); removed, its open task goes with it. A paid order keeps at least one line ("A paid order keeps at least one item.", checked in the delete itself).
- **Not paid after all** (`markOrderUnpaid`, in the menu): clears the paid day, how and the due day and removes the build tasks, only while nothing has started: every line is `to_build` (or `ready` from stock) and no build task is finished. Otherwise "Work has started. Cancel the order instead." (`unpayProblem`, and the same rule in the write's `WHERE`: change both together.)
- **The due day** (`setOrderDueDay`, changed in place on the Money card) is a paid order's only, and never before the day it was paid ("The due day cannot be before the day it was paid.", `dueDayProblem` and the write's `WHERE`). Every open build task moves to it in the same statement; a finished one keeps its day.
- **Cancel** (`cancelOrder`, in the menu, said twice: "Cancel for good?") is final, paid or not. Open build tasks go, finished ones stay. A cancelled order refuses paying, unpaying and the due day; its menu has only Delete, and only if it was never paid.
- **From the task side** (the tasks skill): a build task cannot be deleted, and keeps its project and no repeat whatever a save sends.

## Traps

- `orders.project_id` has no delete action: an order must be deleted before its project. Tests clean up with `deleteOrdersNamed` (`tests/e2e/database.ts`), which does both in one statement.
- Client code imports `order.ts`, `money.ts` and `rules.ts`, never the schema, and `queries.ts` only with `import type`.
- The spec calls actions as the creator the way the page does: a POST with `Next-Action`, the id read from the run's build manifest (`.next-e2e/server/server-reference-manifest.json`, by file, named relative to `src/`, and export name).
- The e2e spec's customers are named `E2E orders: …`. It sets two settings (`lead_time_days`, `build_owner_id`) straight in the tests' database and puts both back after every test as it found them (the row removed if there was none).
- The task actions do not take the order's lock yet (the Schedule's task). Finishing or reopening a build task can land between two statements of an order's transaction, and reopening a finished one after its order was cancelled or its line turned From stock leaves it open. A task-side write that touches a build task or its line must lock the order first, and in the same order as here (the order, then its lines and tasks), then run the reconcile.
- The spec's bare-transaction tests import `statements.ts`: keep it free of `server-only` and the database.
