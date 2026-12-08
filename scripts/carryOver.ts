/**
 * The body of `scripts/carry-over-todos.ts` and `scripts/carry-over-events.ts`, with the database handed in so a
 * test can stand it in. Prints the host label first; a dry run unless `--apply`, which must name the database
 * (`--host <label>`, the label the dry run prints) and adds every row in one all-or-nothing batch.
 *
 * What it prints is the old id, the outcome, the owner's first name and the days: never a title, notes, a
 * description or an email address (they are the studio's own business).
 */
import { mapEvent, pastEventFormLimits, type NewEvent, type OldEvent } from '@/carryover/events'
import { mapTodo, pastTaskFormLimits, type NewTask, type OldSubtask, type OldTodo, type Person } from '@/carryover/todos'
import { RunnerError, safeErrorLine } from './migrations'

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
    const detail = [who, task.dueDay ?? 'no date', result.ownerNote, ...pastTaskFormLimits(task)].filter(Boolean).join('  ')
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
    const detail = [`${e.startTime ? '' : 'all day  '}${from} to ${to}${repeat}`, ...pastEventFormLimits(e)].join('  ')
    if (source.carried.has(old.id)) return { oldId: old.id, outcome: 'already carried', detail }
    return { oldId: old.id, outcome: 'carry', detail, row: e }
  })
}

/** Where the connection came from: this command's environment, or `.env.local` (always the copy). */
export type ConnectionSource = 'environment' | '.env.local'

export type CarryOverDeps<Row> = {
  /** The first label of the connection's host. */
  hostLabel: string
  /** Whether DATABASE_URL was already in the process environment before `.env.local` was loaded. */
  source: ConnectionSource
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
function totals(noun: Noun, lines: PlanLine<unknown>[]): string {
  const toAdd = lines.filter((l) => l.row).length
  const split = noun === 'to-dos' ? ` (${count(lines, 'carry done')} done, ${count(lines, 'carry open')} open)` : ''
  const name = lines.length === 1 ? noun.slice(0, -1) : noun
  return `${lines.length} ${name}: ${toAdd} to add${split}, ${count(lines, 'already carried')} already carried, ${count(lines, 'skip')} skipped.`
}

type Noun = 'to-dos' | 'events'

export async function runCarryOver<Row>(noun: Noun, script: string, args: readonly string[], deps: CarryOverDeps<Row>): Promise<number> {
  const apply = args.includes('--apply')
  const production = args.includes('--production')
  // The first line says which database this is, where its connection came from, and whether this run writes to it
  const from = deps.source === 'environment' ? "this command's environment" : '.env.local (the copy)'
  deps.log(`Database: ${deps.hostLabel}, from ${from}. ${apply ? 'APPLY: this run writes to it.' : 'Dry run, nothing will be written.'}`)
  const known = ['--apply', '--host', '--production']
  const unknown = args.filter((a, i) => !known.includes(a) && args[i - 1] !== '--host')
  if (unknown.length > 0) throw new RunnerError(`Usage: npx tsx scripts/${script} [--production] [--apply --host <label>]`)
  // Before anything is read: a production run must not have fallen back to the copy
  if (production && deps.source === '.env.local') {
    throw new RunnerError("--production, but DATABASE_URL came from .env.local, which is the copy. Nothing read. Give production's DATABASE_URL in this command's environment.")
  }
  if (!production && deps.source === 'environment') {
    deps.log("Caution: this run is not reading .env.local. If this database is production, add --production.")
  }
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
  } catch (error) {
    deps.log(safeErrorLine(error, 'The batch failed'))
    deps.log('The batch is one transaction, so most likely nothing was added. But if the database committed and its answer was lost, all of it was.')
    deps.log('Next: run the same command without --apply. "already carried" shows what landed. Then --apply again adds only what is missing.')
    return 1
  }
  const raced = rows.length - added
  deps.log(`Added ${added}.${raced > 0 ? ` ${raced} were carried meanwhile and left as they are.` : ''}`)
  return 0
}
