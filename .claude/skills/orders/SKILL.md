---
name: orders
description: Use when changing orders (the list, an order's page, its customer, lines or money), an order's project, how an order is made or deleted, or anything that shows an order's label to someone else
---

# Orders

One list for every sale, whatever its source (`manual` now; `legacy`, `stripe` and `custom_link` later in stage 3 and stage 5). Admins only: the pages call `requireSection('orders')` (a creator lands on Home), every action `requireSectionForAction('orders')`. Paying, due days, build tasks, the Schedule and Numbers come later in stage 3; the Schedule and Numbers tabs are empty pages until then.

## What an order is

A number (the database's), a customer (name, email, delivery, address, where it came from), its lines (title, collection, quantity, price each, from stock, a state), shipping and tax, the day it was placed, and later the day it was paid, how, and when it is due. And **its own project**, from the moment it is made: the order page is a project page (to-dos, links, notes) with the customer, the items and the money on top.

## Files

```
src/orders/order.ts        Order, OrderItem, OrderSummary, OrderStatus; the source, delivery, paid-via and item-state lists
                           (mirroring the schema's; a test holds them equal); COLLECTIONS, CHANNELS, DELIVERY_LABELS;
                           orderLabel, itemsLine (pure, client-safe)
src/orders/money.ts        MAX_ORDER_CENTS, lineCents, totalsOf (pure)
src/orders/rules.ts        orderStatus, dueDayFor, listDayOf, groupOrders, STATUS_LABELS, STATUS_TONES (pure)
src/orders/queries.ts      listOrders (OrderSummary, in no order: groupOrders sorts), getOrder (null if none)
src/orders/actions.ts      createOrder, saveOrderDetails, saveOrderMoney, addOrderItem, updateOrderItem, removeOrderItem, deleteOrder
src/orders/projectAccess.ts orderProjectAccess: the one check the project and task actions make for an order's project
src/orders/OrdersHeader.tsx the three pages' header (New order) and tabs: Orders, Schedule, Numbers
src/orders/NewOrderButton.tsx the primary button: the customer's name, then on to the order
src/orders/OrderList.tsx   the List, grouped; a row opens the order
src/orders/CustomerCard.tsx, ItemsCard.tsx, ItemDialog.tsx, MoneyCard.tsx, OrderActions.tsx   the order page's parts
src/app/(office)/orders/page.tsx, [id]/page.tsx, schedule/page.tsx, numbers/page.tsx
tests/e2e/orders.spec.ts
```

## Rules

- **The number is the database's** (`orders.number`, an identity): never insert it. `createOrder` writes the project with an empty placeholder name, the order, then the project's name from the order's row, in one `db.batch` (the Neon HTTP driver's `sql.transaction`), so the placeholder is never seen. The name is written in SQL (`'Order ' || number || ' · ' || customer_name`, in `createOrder` and `saveOrderDetails` through `projectNameOf`), the same as `orderLabel` in TypeScript: change both together (the browser spec compares them, and its own `makeOrder` names the project with `orderLabel`).
- **The project is the order's.** Its name is always `orderLabel(number, customerName)`: `saveOrderDetails` rewrites it in the same statement as the customer's name. `listProjects` and `listProjectNames` leave it out (it is on no list and in no picker). `getProject` carries `orderId`; `/projects/<its id>` redirects to the order for someone who can see orders and is not found for anyone else. `renameProject`, `setProjectDone` and `deleteProject` refuse it for everyone ("This belongs to an order."). Its notes and links, and `addTask` into it (or `updateTask` moving a task into it), are refused for a role that cannot see orders ("Not allowed."); a task already in it may still be saved by them (a build task given to Mateo). All of these ask `orderProjectAccess(projectId, role)`, once; it is read before the write, which holds because a project never becomes or stops being an order's.
- **What a creator sees of an order**: of a task in its project, the title, the label as plain text, the owner, the due day and the tick; of an event in it, the title and the time. Nothing else. The whole rule is `src/orders/projectAccess.ts`:
  - reads: `hiddenInOrderProject(column, projectIdColumn, role)` blanks a typed column in the read itself for a role that cannot see orders. `listOpenTasks`/`listDoneTasks` (notes) and `listEvents`/`getEvent` (notes, location) take the viewer's role, required, so no page can forget it. `TaskRow.orderId` and `EventRow.orderId` name the order.
  - the page: `TaskList` and `CalendarView` take `canOpenOrders` (pages pass `canSee(user.role, 'orders')`). Without it, the label is plain text and such a row or calendar line opens nothing (the `List`'s `canSelect`); the tick still works.
  - writes: `orderProjectAccess` and `mayWriteInProject`. A creator may tick and reopen a task there (`completeTask`, `reopenTask` ask nothing), and nothing else: `addTask` into it, `updateTask` and `deleteTask` on a task in it (or moved into it), the project's notes and links, `saveEvent` putting an event in it or changing one there, and `deleteEvent` on one, all say "Not allowed.".
- **Money** is integer cents, never negative. A line's total is quantity times price each; the total adds shipping and tax. `saveOrderMoney`, `addOrderItem` and `updateOrderItem` refuse a result past `MAX_ORDER_CENTS` ($9,999,999.99), "That is more than an order can hold.", with the check in the write's own `WHERE` (summed as bigint); a write that changed nothing reads once to tell "gone" from "too much".
- **Limits**: customer name 1 to 200, email empty or a real one up to 320, address up to 2,000, came from up to 100, item 1 to 300, collection up to 100, quantity 1 to 999. Delivery is one of `DELIVERIES`. Came from and collection are plain names picked from `CHANNELS` and `COLLECTIONS`; a stored value the list lacks stays choosable (old orders).
- **Status**: cancelled first, then unpaid, then delivered only when there is a line and every line is delivered; otherwise to make. The list groups Unpaid, To make, Delivered, Cancelled; the first two oldest first, the others newest first, by the day that matters (placed; due for to make; paid for delivered).
- **Delete** only while not paid ("A paid order cannot be deleted. Cancel it instead."; one marked not paid after all can be). One transaction: the order (its lines cascade), then its project (its tasks and links cascade) only if no order points at it. Paid in the meantime, nothing goes.
- A new line goes last (`position`), quantity 1, no collection. Removing a line already gone is ok.

## Traps

- `orders.project_id` has no delete action: an order must be deleted before its project. Tests clean up with `deleteOrdersNamed` (`tests/e2e/database.ts`), which does both in one statement.
- Client code imports `order.ts`, `money.ts` and `rules.ts`, never the schema, and `queries.ts` only with `import type`.
- The spec calls actions as the creator the way the page does: a POST with `Next-Action`, the id read from the run's build manifest (`.next-e2e/server/server-reference-manifest.json`, by file, named relative to `src/`, and export name).
- The e2e spec's customers are named `E2E orders: …`.
