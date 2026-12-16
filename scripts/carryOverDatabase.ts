/**
 * The database side of the carry-over scripts: reading the old to-dos, subtasks, events and sales (never writing
 * them), the users, the two settings an order needs, and what is already carried; and writing the new rows in
 * one transaction. Its own module so the scripts' run stays testable without a database. It takes its connection
 * from the caller and never loads the app's own client, so a test can hand it the tests' database.
 *
 * The old tables use zoneless timestamps holding UTC wall clock. They are read with `to_char` into ISO strings
 * ending `Z`: the raw Neon driver would parse a zoneless timestamp in this machine's zone.
 */
import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import { sql as statement, type SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { NewEvent } from '@/carryover/events'
import { colourNameOf, noonUtc, type NewLegacyOrder, type OldSale } from '@/carryover/sales'
import type { NewTask, OldSubtask } from '@/carryover/todos'
import { projectNameOf } from '@/orders/statements'
import { BUILD_OWNER_KEY, LEAD_TIME_KEY, leadTimeDaysOf } from '@/settings/values'
import { planEvents, planSales, planTodos, type CarryOverDeps, type SaleSource } from './carryOver'
import { RunnerError, databaseLabel } from './migrations'

type Sql = NeonQueryFunction<false, false>

const ISO = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value)
}

function nullableText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value)
}

export async function planTodosFrom(sql: Sql) {
  const [todos, subtasks, users, carried] = await Promise.all([
    sql`select id, title, owner, status, completed, notes,
          to_char(due_date, ${ISO}) as due_date, to_char(created_at, ${ISO}) as created_at, to_char(updated_at, ${ISO}) as updated_at
        from todos order by created_at, id`,
    sql`select todo_id, text, completed from subtasks order by created_at, id`,
    // Id and name only: nothing here needs an email
    sql`select id, name from users`,
    sql`select legacy_todo_id from tasks where legacy_todo_id is not null`,
  ])
  const byTodo = new Map<string, OldSubtask[]>()
  for (const s of subtasks) {
    const list = byTodo.get(String(s.todo_id)) ?? []
    list.push({ text: text(s.text), completed: s.completed === true })
    byTodo.set(String(s.todo_id), list)
  }
  return planTodos({
    todos: todos.map((t) => ({
      id: String(t.id),
      title: text(t.title),
      owner: text(t.owner),
      status: text(t.status),
      completed: t.completed === true,
      dueDate: nullableText(t.due_date),
      notes: nullableText(t.notes),
      createdAt: text(t.created_at),
      updatedAt: text(t.updated_at),
    })),
    subtasks: byTodo,
    users: users.map((u) => ({ id: String(u.id), name: text(u.name) })),
    carried: new Set(carried.map((r) => String(r.legacy_todo_id))),
  })
}

export async function planEventsFrom(sql: Sql) {
  const [events, carried] = await Promise.all([
    sql`select id, title, description, location, all_day, recurring_pattern,
          to_char(start_time, ${ISO}) as start_time, to_char(end_time, ${ISO}) as end_time,
          to_char(recurring_end_date, ${ISO}) as recurring_end_date,
          to_char(created_at, ${ISO}) as created_at, to_char(updated_at, ${ISO}) as updated_at
        from calendar_events order by start_time, id`,
    sql`select legacy_event_id from events where legacy_event_id is not null`,
  ])
  return planEvents({
    events: events.map((e) => ({
      id: String(e.id),
      title: text(e.title),
      description: nullableText(e.description),
      location: nullableText(e.location),
      allDay: e.all_day === true,
      startTime: text(e.start_time),
      endTime: text(e.end_time),
      recurringPattern: nullableText(e.recurring_pattern),
      recurringEndDate: nullableText(e.recurring_end_date),
      createdAt: text(e.created_at),
      updatedAt: text(e.updated_at),
    })),
    carried: new Set(carried.map((r) => String(r.legacy_event_id))),
  })
}

/**
 * The old sales with what each points at by name (its product, that product's collection, the colour that
 * collection calls the sale's hex, its channel) and its subtasks, oldest typed first; the users by id and name;
 * the lead time and who build tasks go to, as Settings has them; and the old ids already carried. Reads only.
 */
export async function readSaleSource(sql: Sql): Promise<SaleSource> {
  const [sales, subtasks, users, settings, carriedOrders, carriedLines] = await Promise.all([
    sql`select s.id, s.name, p.name as product_name, c.name as collection_name, c.available_colors, s.selected_color, s.revenue,
          to_char(s.placement_date, ${ISO}) as placed_at, to_char(s.created_at, ${ISO}) as created_at,
          s.delivery_method, ch.name as channel_name, s.status, s.notes
        from sales s
        left join products p on p.id = s.product_id
        left join collections c on c.id = p.collection_id
        left join sale_channels ch on ch.id = s.channel_id
        order by s.created_at, s.id`,
    sql`select sale_id, text, completed from sale_subtasks order by created_at, id`,
    // Id and name only: nothing here needs an email
    sql`select id, name from users`,
    // The build owner counts only when a user has that id: the join getBuildOwnerId makes
    sql`select s.key, s.value, u.id as user_id from settings s left join users u on u.id = s.value where s.key in (${LEAD_TIME_KEY}, ${BUILD_OWNER_KEY})`,
    sql`select legacy_sale_id from orders where legacy_sale_id is not null`,
    sql`select legacy_sale_id from order_items where legacy_sale_id is not null`,
  ])
  const bySale = new Map<string, OldSale['subtasks']>()
  for (const s of subtasks) {
    const list = bySale.get(String(s.sale_id)) ?? []
    list.push({ text: text(s.text), completed: s.completed === true })
    bySale.set(String(s.sale_id), list)
  }
  const setting = (key: string) => settings.find((row) => row.key === key)
  return {
    sales: sales.map((s) => ({
      id: String(s.id),
      name: text(s.name),
      productName: nullableText(s.product_name),
      collectionName: nullableText(s.collection_name),
      colorName: colourNameOf(s.available_colors, nullableText(s.selected_color)),
      revenueCents: s.revenue === null || s.revenue === undefined ? null : Number(s.revenue),
      placedAt: text(s.placed_at),
      createdAt: text(s.created_at),
      deliveryMethod: text(s.delivery_method),
      channelName: nullableText(s.channel_name),
      status: text(s.status),
      notes: nullableText(s.notes),
      subtasks: bySale.get(String(s.id)) ?? [],
    })),
    users: users.map((u) => ({ id: String(u.id), name: text(u.name) })),
    leadDays: leadTimeDaysOf(nullableText(setting(LEAD_TIME_KEY)?.value)),
    buildOwnerId: nullableText(setting(BUILD_OWNER_KEY)?.user_id),
    carriedOrders: new Set(carriedOrders.map((r) => String(r.legacy_sale_id))),
    carriedLines: new Set(carriedLines.map((r) => String(r.legacy_sale_id))),
  }
}

/** How many rows a batch's statements returned: the rows each insert actually added. */
function added(results: unknown[]): number {
  return results.reduce<number>((n, r) => n + (Array.isArray(r) ? r.length : 0), 0)
}

/**
 * Inserts the tasks in one non-interactive transaction over HTTP: every insert lands, or none does. A to-do
 * carried meanwhile is left as it is (`on conflict (legacy_todo_id) do nothing`). No repeat, no `repeat_of_id`,
 * no project.
 */
export async function insertTasks(sql: Sql, rows: readonly NewTask[]): Promise<number> {
  const results = await sql.transaction(
    rows.map((t) => sql`insert into tasks (id, title, owner_id, due_day, notes, completed_at, legacy_todo_id, created_at, updated_at)
      values (${crypto.randomUUID()}, ${t.title}, ${t.ownerId}, ${t.dueDay}::date, ${t.notes}, ${t.completedAt}::timestamptz,
        ${t.legacyTodoId}, ${t.createdAt}::timestamptz, ${t.updatedAt}::timestamptz)
      on conflict (legacy_todo_id) do nothing
      returning id`),
  )
  return added(results)
}

/** Inserts the events the same way (`on conflict (legacy_event_id) do nothing`). No project. */
export async function insertEvents(sql: Sql, rows: readonly NewEvent[]): Promise<number> {
  const results = await sql.transaction(
    rows.map((e) => sql`insert into events (id, title, start_day, end_day, start_time, end_time, location, notes, repeat, repeat_until,
        legacy_event_id, created_at, updated_at)
      values (${crypto.randomUUID()}, ${e.title}, ${e.startDay}::date, ${e.endDay}::date, ${e.startTime}, ${e.endTime}, ${e.location},
        ${e.notes}, ${e.repeat}, ${e.repeatUntil}::date, ${e.legacyEventId}, ${e.createdAt}::timestamptz, ${e.updatedAt}::timestamptz)
      on conflict (legacy_event_id) do nothing
      returning id`),
  )
  return added(results)
}

/**
 * Who build tasks go to, stored as the setting (saveBuildOwner's upsert), only while the setting names nobody:
 * the check is in the write itself, so a pick made in Settings meanwhile is never replaced.
 */
function storeBuildOwner(ownerId: string): SQL {
  return statement`
    insert into settings (key, value, updated_at)
    select ${BUILD_OWNER_KEY}, u.id, now() from users u where u.id = ${ownerId}
    on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at
    where not exists (select 1 from users named where named.id = settings.value)`
}

/**
 * One order's statements, to run in this order inside the batch: its project, the order (answering its id when
 * this run added it), the project's name from the order's stored number (createOrder's own expression), its
 * tasks, then its lines, each pointing at the build task made just before it. Every statement after the first
 * writes only beside the row the one before it made, so an order carried meanwhile adds nothing at all.
 */
function orderStatements({ order, project, items, tasks }: NewLegacyOrder): SQL[] {
  return [
    statement`
      insert into projects (id, name, notes)
      select ${project.id}, '', ${project.notes}
      where not exists (select 1 from orders o where o.legacy_sale_id = ${order.legacySaleId})`,
    statement`
      insert into orders (id, source, customer_name, customer_email, delivery, address, channel, shipping_cents, tax_cents,
        placed_day, paid_day, paid_via, due_day, cancelled_at, project_id, legacy_sale_id, created_at, updated_at)
      select ${order.id}, ${order.source}, ${order.customerName}, ${order.customerEmail}, ${order.delivery}, ${order.address}, ${order.channel},
        ${order.shippingCents}::int, ${order.taxCents}::int, ${order.placedDay}::date, ${order.paidDay}::date, ${order.paidVia}::varchar,
        ${order.dueDay}::date, ${order.cancelledAt}::timestamptz, p.id, ${order.legacySaleId}, ${order.createdAt}::timestamptz, ${order.updatedAt}::timestamptz
      from projects p where p.id = ${project.id}
      returning id`,
    statement`update projects set name = (select ${projectNameOf('o')} from orders o where o.id = ${order.id}) where id = ${project.id}`,
    // A subtask that was finished has no time of its own: noon UTC of the day the sale was typed for
    ...tasks.map((task) => statement`
      insert into tasks (id, title, owner_id, due_day, project_id, completed_at)
      select ${task.id}, ${task.title}, ${task.ownerId}::varchar, ${task.dueDay}::date, o.project_id, ${task.completed ? noonUtc(order.placedDay) : null}::timestamptz
      from orders o where o.id = ${order.id}`),
    ...items.map((item) => statement`
      insert into order_items (id, order_id, position, title, collection, quantity, unit_cents, from_stock, state, task_id, legacy_sale_id, created_at, updated_at)
      select ${item.id}, o.id, ${item.position}::int, ${item.title}, ${item.collection}, ${item.quantity}::int, ${item.unitCents}::int, ${item.fromStock}::boolean,
        ${item.state}, ${item.taskId}::varchar, ${item.legacySaleId}, ${item.createdAt}::timestamptz, ${item.updatedAt}::timestamptz
      from orders o where o.id = ${order.id}`),
  ]
}

const dialect = new PgDialect()

/**
 * Writes the orders in one non-interactive transaction over HTTP, one after another in the order given, so the
 * numbers the database gives them follow it: every order lands with its project, lines and tasks, or nothing
 * does. An order whose first sale was carried meanwhile is left as it is. When a build task has an owner and
 * Settings names nobody, that owner is stored as the setting in the same transaction. Returns how many orders
 * were added.
 */
export async function insertOrders(sql: Sql, rows: readonly NewLegacyOrder[]): Promise<number> {
  const owner = rows.flatMap((row) => row.tasks).find((task) => task.itemId !== null && task.ownerId !== null)?.ownerId
  const statements: SQL[] = owner ? [storeBuildOwner(owner)] : []
  const orderAt: number[] = []
  for (const row of rows) {
    // the order's own insert is the second of its statements
    orderAt.push(statements.length + 1)
    statements.push(...orderStatements(row))
  }
  const results = await sql.transaction(
    statements.map((one) => {
      const query = dialect.sqlToQuery(one)
      return sql.query(query.sql, query.params)
    }),
  )
  return orderAt.filter((at) => added([results[at]]) > 0).length
}

function connect(url: string | undefined) {
  const sql = url ? neon(url) : null
  return () => {
    if (!sql) throw new RunnerError('No database.')
    return sql
  }
}

/** The to-do script's database dependencies for a connection string. */
export function todoDeps(url: string | undefined): Pick<CarryOverDeps<NewTask>, 'hostLabel' | 'plan' | 'insertAll'> {
  const database = connect(url)
  return { hostLabel: databaseLabel(url), plan: async () => ({ lines: await planTodosFrom(database()) }), insertAll: (rows) => insertTasks(database(), rows) }
}

/** The event script's database dependencies for a connection string. */
export function eventDeps(url: string | undefined): Pick<CarryOverDeps<NewEvent>, 'hostLabel' | 'plan' | 'insertAll'> {
  const database = connect(url)
  return { hostLabel: databaseLabel(url), plan: async () => ({ lines: await planEventsFrom(database()) }), insertAll: (rows) => insertEvents(database(), rows) }
}

/** The sales script's database dependencies for a connection string. */
export function saleDeps(url: string | undefined): Pick<CarryOverDeps<NewLegacyOrder>, 'hostLabel' | 'plan' | 'insertAll'> {
  const database = connect(url)
  return {
    hostLabel: databaseLabel(url),
    plan: async ({ owner }) => planSales(await readSaleSource(database()), owner),
    insertAll: (rows) => insertOrders(database(), rows),
  }
}
