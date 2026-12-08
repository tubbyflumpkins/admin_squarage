/**
 * The body of `scripts/carry-over-todos.ts` and `scripts/carry-over-events.ts`, with the database handed in so a
 * test can stand it in. Prints the host label first; a dry run unless `--apply`, which must name the database
 * (`--host <label>`, the label the dry run prints) and adds every row in one all-or-nothing batch.
 *
 * What it prints is the old id, the outcome, the owner's first name and the days: never a title, notes, a
 * description or an email address (they are the studio's own business).
 */
import { mapEvent, type NewEvent, type OldEvent } from '@/carryover/events'
import { mapTodo, type NewTask, type OldSubtask, type OldTodo, type Person } from '@/carryover/todos'
import { RunnerError } from './migrations'

/** One old row's line in the plan. `row` is set only for a row still to add. */
export type PlanLine<Row> = {
  oldId: string
  outcome: 'carry open' | 'carry done' | 'carry' | 'skip' | 'already carried'
  /** For a carried row, who and when; for a skipped one, why. */
  detail: string
  row?: Row
}

export type TodoSource = {
  todos: OldTodo[]
  /** Each to-do's subtasks, in the order they were made. */
  subtasks: Map<string, OldSubtask[]>
  users: Person[]
  /** The old ids already in `tasks.legacy_todo_id`. */
  carried: Set<string>
}

export type EventSource = {
  events: OldEvent[]
  /** The old ids already in `events.legacy_event_id`. */
  carried: Set<string>
}

/** Every to-do's line: carried rows are open or done, with their owner's first name (or nobody) and due day. */
export function planTodos(source: TodoSource): PlanLine<NewTask>[] {
  const firstName = new Map(source.users.map((u) => [u.id, u.name.trim().split(/\s+/)[0] ?? '']))
  return source.todos.map((todo) => {
    const result = mapTodo(todo, source.subtasks.get(todo.id) ?? [], source.users)
    if ('skip' in result) return { oldId: todo.id, outcome: 'skip', detail: result.skip }
    const { task } = result
    const who = task.ownerId ? firstName.get(task.ownerId)! : 'nobody'
    const detail = [who, task.dueDay ?? 'no date', result.ownerNote].filter(Boolean).join('  ')
    if (source.carried.has(todo.id)) return { oldId: todo.id, outcome: 'already carried', detail }
    return { oldId: todo.id, outcome: task.completedAt ? 'carry done' : 'carry open', detail, row: task }
  })
}

/** Every event's line: carried rows with their days (and times, and repeat). */
export function planEvents(source: EventSource): PlanLine<NewEvent>[] {
  return source.events.map((old) => {
    const result = mapEvent(old)
    if ('skip' in result) return { oldId: old.id, outcome: 'skip', detail: result.skip }
    const e = result.event
    const from = e.startTime ? `${e.startDay} ${e.startTime}` : e.startDay
    const to = e.endTime ? `${e.endDay} ${e.endTime}` : e.endDay
    const repeat = e.repeat ? `  ${e.repeat}${e.repeatUntil ? ` until ${e.repeatUntil}` : ''}` : ''
    const detail = `${e.startTime ? '' : 'all day  '}${from} to ${to}${repeat}`
    if (source.carried.has(old.id)) return { oldId: old.id, outcome: 'already carried', detail }
    return { oldId: old.id, outcome: 'carry', detail, row: e }
  })
}

export type CarryOverDeps<Row> = {
  /** The first label of the connection's host. */
  hostLabel: string
  /** Reads the old rows and what is already carried, and plans every line. Reads only. */
  plan: () => Promise<PlanLine<Row>[]>
  /** Every row in one transaction, `on conflict do nothing`: all land, or none. Returns how many were added. */
  insertAll: (rows: Row[]) => Promise<number>
  log: (line: string) => void
}

function count(lines: PlanLine<unknown>[], outcome: PlanLine<unknown>['outcome']): number {
  return lines.filter((l) => l.outcome === outcome).length
}

/** The totals line. To-dos split what is to carry into done and open; events have one kind. */
function totals(noun: string, lines: PlanLine<unknown>[]): string {
  const toAdd = lines.filter((l) => l.row).length
  const split = noun === 'to-dos' ? ` (${count(lines, 'carry done')} done, ${count(lines, 'carry open')} open)` : ''
  return `${lines.length} ${noun}: ${toAdd} to add${split}, ${count(lines, 'already carried')} already carried, ${count(lines, 'skip')} skipped.`
}

export async function runCarryOver<Row>(noun: 'to-dos' | 'events', script: string, args: readonly string[], deps: CarryOverDeps<Row>): Promise<number> {
  deps.log(`Database: ${deps.hostLabel}`)
  const unknown = args.filter((a, i) => a !== '--apply' && a !== '--host' && args[i - 1] !== '--host')
  if (unknown.length > 0) throw new RunnerError(`Usage: npx tsx scripts/${script} [--apply --host <label>]`)
  const apply = args.includes('--apply')
  const hostAt = args.indexOf('--host')
  const host = hostAt >= 0 ? args[hostAt + 1] : undefined
  // Before anything is read: a write must name the database it means
  if (apply && host === undefined) throw new RunnerError(`--apply needs --host <label>: the database label above (${deps.hostLabel}).`)
  if (apply && host !== deps.hostLabel) throw new RunnerError(`--host ${host} is not this database (${deps.hostLabel}). Nothing added.`)

  const lines = await deps.plan()
  const width = Math.max(0, ...lines.map((l) => l.oldId.length))
  for (const line of lines) deps.log(`${line.oldId.padEnd(width)}  ${line.outcome.padEnd(15)}  ${line.detail}`)
  deps.log('')
  deps.log(totals(noun, lines))
  const rows = lines.flatMap((l) => (l.row ? [l.row] : []))
  if (!apply) {
    deps.log(rows.length > 0 ? `Dry run: would add ${rows.length}. Add --apply --host ${deps.hostLabel} to write.` : 'Dry run: nothing left to add.')
    return 0
  }
  if (rows.length === 0) {
    deps.log('Nothing to add.')
    return 0
  }
  let added: number
  try {
    added = await deps.insertAll(rows)
  } catch {
    deps.log('Nothing added: the batch failed, so no row of it was written.')
    return 1
  }
  const raced = rows.length - added
  deps.log(`Added ${added}.${raced > 0 ? ` ${raced} were carried meanwhile and left as they are.` : ''}`)
  return 0
}
