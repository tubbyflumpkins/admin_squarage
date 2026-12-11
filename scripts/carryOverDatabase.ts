/**
 * The database side of the carry-over scripts: reading the old to-dos, subtasks and events (never writing them),
 * the users, and what is already carried; and writing the new rows in one transaction. Its own module so the
 * scripts' run stays testable without a database.
 *
 * The old tables use zoneless timestamps holding UTC wall clock. They are read with `to_char` into ISO strings
 * ending `Z`: the raw Neon driver would parse a zoneless timestamp in this machine's zone.
 */
import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import type { NewEvent } from '@/carryover/events'
import type { NewTask, OldSubtask } from '@/carryover/todos'
import { planEvents, planTodos, type CarryOverDeps } from './carryOver'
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
