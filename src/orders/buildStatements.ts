import { sql, type SQL } from 'drizzle-orm'
import type { Day } from '@/kit/days'
import type { PaidVia } from './order'

// The SQL that writes what planBuildTasks says, for the order actions. The Neon HTTP driver has no interactive
// transactions: an action reads the order, plans in TypeScript, then hands every statement over at once. So
// each statement here checks for itself, against the rows as they are when it runs, everything the plan read:
// a stale plan can leave something undone (the action then settles it), never write something wrong.

/**
 * The order's row, locked until the transaction ends: the first statement of every order write. Writes to one
 * order then run one after another, and each later statement (which sees what was committed before it began)
 * reads the order and its lines as the write before left them.
 */
export function lockOrder(orderId: string): SQL {
  return sql`select id from orders where id = ${orderId} for update`
}

/** One build task to make: the plan's line, title and day, the id it will have, and the line as it was read. */
export type Claim = { itemId: string; taskId: string; title: string; dueDay: Day; lineTitle: string; quantity: number }

/**
 * Two CTEs, `claimed` and `made`. The claim points each line at its new task only while the order row `source`
 * gives (aliased `o`) is paid, not cancelled and due that day, and the line still has no task, is still to make
 * and still reads as planned. The task is inserted only from a row the claim took, so a line claimed already (a
 * second run, another tab) makes nothing. The line's foreign key to the task is checked when the statement ends,
 * by when both rows are there.
 */
function claimCtes(source: SQL, claims: readonly Claim[], ownerId: string | null): SQL {
  const rows = sql.join(
    claims.map((c) => sql`(${c.itemId}::varchar, ${c.taskId}::varchar, ${c.title}::text, ${c.dueDay}::date, ${c.lineTitle}::text, ${c.quantity}::int)`),
    sql`, `,
  )
  return sql`claimed as (
      update order_items it set task_id = v.task_id, updated_at = now()
      from ${source} o, (values ${rows}) as v(item_id, task_id, title, due_day, line_title, quantity)
      where it.id = v.item_id and it.order_id = o.id
        and o.paid_day is not null and o.cancelled_at is null and o.due_day = v.due_day
        and it.task_id is null and not it.from_stock and it.state in ('to_build', 'building')
        and it.title = v.line_title and it.quantity = v.quantity
      returning v.task_id, v.title, v.due_day, o.project_id
    ), made as (
      insert into tasks (id, title, owner_id, due_day, project_id)
      select task_id, title, ${ownerId}::varchar, due_day, project_id from claimed
      returning id
    )`
}

/** Makes the planned build tasks of an order that is already paid; `made` says how many it made. */
export function claimBuildTasks(claims: readonly Claim[], ownerId: string | null): SQL {
  return sql`with ${claimCtes(sql`orders`, claims, ownerId)} select count(*)::int as made from made`
}

/**
 * Removes these tasks, each only while it is open, still its line's task, and its line or order gives the
 * reason: the line is from stock, or the order is not paid, or it is cancelled. A finished task never goes.
 * (The line's task_id clears by its foreign key.)
 */
export function removeBuildTasks(taskIds: readonly string[]): SQL {
  return sql`
    delete from tasks t using order_items it, orders o
    where t.id in ${[...taskIds]} and t.completed_at is null and it.task_id = t.id and o.id = it.order_id
      and (it.from_stock or o.paid_day is null or o.cancelled_at is not null)
    returning t.id`
}

/**
 * Marks an order paid, all in one statement. The update takes the order only while it is not paid, not
 * cancelled and has a line; everything else reads from the row that update returned (`paid`), so a second call
 * (a double press, another tab), whose update takes no row, changes no line and makes no task. A line from
 * stock still to build or being built becomes ready. Answers `paid` (1 when this call paid it) and `made`.
 */
export function markPaid(order: { id: string; paidDay: Day; paidVia: PaidVia; dueDay: Day }, claims: readonly Claim[], ownerId: string | null): SQL {
  const build = claims.length > 0 ? sql`, ${claimCtes(sql`paid`, claims, ownerId)}` : sql``
  const made = claims.length > 0 ? sql`(select count(*)::int from made)` : sql`0`
  return sql`
    with paid as (
      update orders o set paid_day = ${order.paidDay}, paid_via = ${order.paidVia}, due_day = ${order.dueDay}, updated_at = now()
      where o.id = ${order.id} and o.paid_day is null and o.cancelled_at is null
        and exists (select 1 from order_items i where i.order_id = o.id)
      returning o.id, o.project_id, o.paid_day, o.due_day, o.cancelled_at
    ), stocked as (
      update order_items it set state = 'ready', updated_at = now()
      from paid
      where it.order_id = paid.id and it.from_stock and it.state in ('to_build', 'building')
      returning it.id
    )${build}
    select (select count(*)::int from paid) as paid, ${made} as made`
}
