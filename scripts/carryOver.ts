/**
 * The body of `scripts/carry-over-todos.ts`, `scripts/carry-over-events.ts` and `scripts/carry-over-sales.ts`,
 * with the database handed in so a test can stand it in. Prints the host label first; a dry run unless
 * `--apply`, which must name the database (`--host <label>`, the label the dry run prints) and adds every row in
 * one all-or-nothing batch.
 *
 * What it prints is the old id, the outcome, the owner's first name and the days: never a title, notes, a
 * description or an email address (they are the studio's own business). A sale's line adds its item, its day
 * and its amount, and never the customer's name.
 */
import { mapEvent, pastEventFormLimits, type NewEvent, type OldEvent } from '@/carryover/events'
import { groupSales, isOpenSale, lineTitleOf, mapSaleGroup, paidLinesOf, typedDayOf, type NewLegacyOrder, type OldSale } from '@/carryover/sales'
import { mapTodo, ownerOf, pastTaskFormLimits, type NewTask, type OldSubtask, type OldTodo, type Person } from '@/carryover/todos'
import { shortMonth } from '@/kit/days'
import { formatMoney } from '@/kit/money'
import { numbersFor } from '@/orders/numbers'
import type { OrderStatus } from '@/orders/order'
import { STATUS_LABELS, orderStatus } from '@/orders/rules'
import { RunnerError, requireHostForApply, safeErrorLine } from './migrations'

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

export type SaleSource = {
  /** Every old sale, with its product, collection, colour and channel by name, and its subtasks. */
  sales: OldSale[]
  users: Person[]
  /** The lead time, as Settings has it. */
  leadDays: number
  /** Who build tasks go to, as Settings has it: null when it names nobody. */
  buildOwnerId: string | null
  /** The old ids already in `orders.legacy_sale_id`: each is the first sale of a carried group. */
  carriedOrders: Set<string>
  /** The old ids already in `order_items.legacy_sale_id`. */
  carriedLines: Set<string>
}

/** What a plan found: every line and, where the one-line totals do not say enough (sales), its own. */
export type Plan<Row> = { lines: PlanLine<Row>[]; totals?: string[] }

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

const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** A group's items and amounts, each after the first under its own sale's id: "Chuck, Green $850 + sale-2: Harper $450". */
function itemsOf(group: readonly OldSale[]): string {
  return group
    .map((sale, i) => `${i > 0 ? `${sale.id}: ` : ''}${lineTitleOf(sale) ?? 'no product'} ${formatMoney(sale.revenueCents ?? 0)}${sale.revenueCents === null ? ' (no amount stored)' : ''}`)
    .join(' + ')
}

/** Where an order to write stands, by the orders' own rule. A carried sale never met Stripe. */
function standingOf(row: NewLegacyOrder): OrderStatus {
  return orderStatus({
    cancelled: row.order.cancelledAt !== null, paidDay: row.order.paidDay, paidVia: row.order.paidVia, items: row.items,
    paymentPendingAt: null, stripePaidCents: null, refundedCents: null,
  })
}

/** The sales' totals: sales and orders, then of what is to add its lines, where they stand, its build tasks, and its revenue by month. */
function salesTotals(source: SaleSource, lines: PlanLine<NewLegacyOrder>[], notes: string[]): string[] {
  const count = (outcome: PlanLine<unknown>['outcome']) => lines.filter((l) => l.outcome === outcome).length
  const rows = lines.flatMap((l) => (l.row ? [l.row] : []))
  const totals = [`${some(source.sales.length, 'sale')} in ${some(lines.length, 'order')}: ${rows.length} to add, ${count('already carried')} already carried, ${count('skip')} skipped.`]
  if (rows.length > 0) {
    const standing = (['delivered', 'to_make', 'cancelled', 'unpaid'] as const)
      .map((status) => ({ status, n: rows.filter((row) => standingOf(row) === status).length }))
      .filter(({ n }) => n > 0)
      .map(({ status, n }) => `${n} ${STATUS_LABELS[status].toLowerCase()}`)
    const tasks = rows.flatMap((row) => row.tasks)
    const build = tasks.filter((task) => task.itemId !== null)
    const due = [...new Set(build.map((task) => task.dueDay))].sort().join(', ')
    const todos = tasks.length - build.length
    totals.push(
      [
        `To add: ${some(rows.reduce((n, row) => n + row.items.length, 0), 'line')}.`,
        `${standing.join(', ')}.`,
        `${some(build.length, 'build task')}${build.length > 0 ? `, due ${due}` : ''}.`,
        todos > 0 ? `${some(todos, 'to-do')} from subtasks.` : '',
      ].filter(Boolean).join(' '),
    )
    // The revenue Numbers will show for these rows: the page's own sum, over the lines it will count
    const paid = paidLinesOf(rows)
    let all = 0
    for (const year of [...new Set(paid.map((line) => Number(line.paidDay.slice(0, 4))))].sort()) {
      const numbers = numbersFor(year, paid, [])
      const months = numbers.months.filter((m) => m.revenueCents > 0).map((m) => `${shortMonth(m.month)} ${formatMoney(m.revenueCents)}`)
      totals.push(`Revenue ${year}: ${months.join(', ')}. ${formatMoney(numbers.revenueCents)} in all.`)
      all += numbers.revenueCents
    }
    totals.push(`Revenue, every year: ${formatMoney(all)}. Paid and not cancelled, as Numbers counts it.`)
  }
  return [...totals, ...notes]
}

/**
 * Every order-to-be's line, in the order they will be numbered: the first sale's id, where it stands, its day,
 * its items and amounts, and for an open one its build tasks. Never the customer's name, the notes or a
 * subtask's text. A group whose first sale is already an order is left alone.
 *
 * Build tasks go to whoever Settings names. When it names nobody and an open sale is still to carry, `owner`
 * (the `--owner` name) must be one user's first name, matched as the to-do carry-over matches owners (a full
 * name matches nobody); no match, or two, throws before anything is written.
 */
export function planSales(source: SaleSource, owner: string | null): Plan<NewLegacyOrder> {
  const groups = groupSales(source.sales).map((group) => {
    const carried = source.carriedOrders.has(group[0].id)
    return { group, carried, taken: carried ? undefined : group.find((sale) => source.carriedLines.has(sale.id)) }
  })
  const openLeft = groups.some(({ group, carried, taken }) => !carried && !taken && isOpenSale(group[0]))
  let buildOwnerId = source.buildOwnerId
  const notes: string[] = []
  if (openLeft && buildOwnerId === null) {
    if (owner === null) throw new RunnerError('An open sale needs a build task, and Settings names nobody for them. Add --owner "<first name>". Nothing written.')
    const match = ownerOf(owner, source.users)
    if (match.ownerId === null) {
      // Matched to the first word of a user's name only: a full name is nobody's, so the words say what to give
      const whose = match.ownerNote ? 'is the first name of two or more people' : "is nobody's first name. Give a first name only"
      throw new RunnerError(`--owner "${owner}" ${whose}. Nothing written.`)
    }
    buildOwnerId = match.ownerId
  } else if (owner !== null) {
    notes.push(openLeft ? '--owner is not used: Settings already names who build tasks go to.' : '--owner is not used: no open sale is left to carry.')
  }

  const firstName = new Map(source.users.map((u) => [u.id, u.name.trim().split(/\s+/)[0] ?? '']))
  const lines = groups.map(({ group, carried, taken }): PlanLine<NewLegacyOrder> => {
    const oldId = group[0].id
    const what = `${typedDayOf(group[0].placedAt) ?? 'no date'}  ${itemsOf(group)}`
    if (carried) {
      // A sale typed into the group after it was carried is on no order: said, never added to a row someone may have edited
      const missing = group.filter((sale) => !source.carriedLines.has(sale.id)).map((sale) => sale.id)
      const since = missing.length > 0 ? `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not on the carried order: add ${missing.length === 1 ? 'it' : 'them'} by hand` : ''
      return { oldId, outcome: 'already carried', detail: [what, since].filter(Boolean).join('  ') }
    }
    if (taken) return { oldId, outcome: 'skip', detail: `${taken.id} is already a line of a carried order` }
    const result = mapSaleGroup(group, { leadDays: source.leadDays, buildOwnerId })
    if ('skip' in result) return { oldId, outcome: 'skip', detail: result.skip }
    const row = result.order
    const build = row.tasks.filter((task) => task.itemId !== null)
    const todos = row.tasks.length - build.length
    const detail = [
      `${STATUS_LABELS[standingOf(row)].toLowerCase().padEnd(9)}  ${what}`,
      build.length > 0 ? `${some(build.length, 'build task')} for ${(buildOwnerId && firstName.get(buildOwnerId)) || 'nobody'}, due ${row.order.dueDay}` : '',
      todos > 0 ? `${some(todos, 'to-do')} from its subtasks` : '',
    ].filter(Boolean).join('  ')
    return { oldId, outcome: 'carry', detail, row }
  })
  return { lines, totals: salesTotals(source, lines, notes) }
}

/** Where the connection came from: this command's environment, or `.env.local` (always the copy). */
export type ConnectionSource = 'environment' | '.env.local'

export type CarryOverDeps<Row> = {
  /** The first label of the connection's host. */
  hostLabel: string
  /** Whether DATABASE_URL was already in the process environment before `.env.local` was loaded. */
  source: ConnectionSource
  /** Reads the old rows and what is already carried, and plans every line. Reads only. `owner` is `--owner`'s name (sales), or null. */
  plan: (options: { owner: string | null }) => Promise<Plan<Row>>
  /** Every row in one transaction, `on conflict do nothing`: all land, or none. Returns how many were added. */
  insertAll: (rows: Row[]) => Promise<number>
  log: (line: string) => void
}

function count(lines: PlanLine<unknown>[], outcome: PlanLine<unknown>['outcome']): number {
  return lines.filter((l) => l.outcome === outcome).length
}

/** The totals line. To-dos split what is to carry into done and open; events have one kind. (The sales' plan brings its own.) */
function totals(noun: Noun, lines: PlanLine<unknown>[]): string {
  const toAdd = lines.filter((l) => l.row).length
  const split = noun === 'to-dos' ? ` (${count(lines, 'carry done')} done, ${count(lines, 'carry open')} open)` : ''
  const name = lines.length === 1 ? noun.slice(0, -1) : noun
  return `${lines.length} ${name}: ${toAdd} to add${split}, ${count(lines, 'already carried')} already carried, ${count(lines, 'skip')} skipped.`
}

type Noun = 'to-dos' | 'events' | 'sales'

export async function runCarryOver<Row>(noun: Noun, script: string, args: readonly string[], deps: CarryOverDeps<Row>): Promise<number> {
  const apply = args.includes('--apply')
  const production = args.includes('--production')
  // The first line says which database this is, where its connection came from, and whether this run writes to it
  const from = deps.source === 'environment' ? "this command's environment" : '.env.local (the copy)'
  deps.log(`Database: ${deps.hostLabel}, from ${from}. ${apply ? 'APPLY: this run writes to it.' : 'Dry run, nothing will be written.'}`)
  // --owner (who build tasks go to) is the sales script's alone
  const named = noun === 'sales' ? ['--host', '--owner'] : ['--host']
  const known = ['--apply', '--production', ...named]
  const unknown = args.filter((a, i) => !known.includes(a) && !named.includes(args[i - 1]))
  const ownerAt = noun === 'sales' ? args.indexOf('--owner') : -1
  const owner = ownerAt >= 0 ? args[ownerAt + 1] : null
  if (unknown.length > 0 || owner === undefined || owner?.startsWith('--') || owner?.trim() === '') {
    throw new RunnerError(`Usage: npx tsx scripts/${script} [--production] [--apply --host <label>]${noun === 'sales' ? ' [--owner "<first name>"]' : ''}`)
  }
  // Before anything is read: a production run must not have fallen back to the copy
  if (production && deps.source === '.env.local') {
    throw new RunnerError("--production, but DATABASE_URL came from .env.local, which is the copy. Nothing read. Give production's DATABASE_URL in this command's environment.")
  }
  if (!production && deps.source === 'environment') {
    deps.log("Caution: this run is not reading .env.local. If this database is production, add --production.")
  }
  // Before anything is read: a write must name the database it means
  requireHostForApply(args, deps.hostLabel)

  const planned = await deps.plan({ owner })
  const { lines } = planned
  const width = Math.max(0, ...lines.map((l) => l.oldId.length))
  for (const line of lines) deps.log(`${line.oldId.padEnd(width)}  ${line.outcome.padEnd(15)}  ${line.detail}`)
  deps.log('')
  for (const line of planned.totals ?? [totals(noun, lines)]) deps.log(line)
  const rows = lines.flatMap((l) => (l.row ? [l.row] : []))
  if (!apply) {
    // The hint repeats the flags this run was given: the apply it describes is then the whole command, not one that stops again
    const given = [production ? '--production' : '', owner ? `--owner "${owner}"` : ''].filter(Boolean).join(' ')
    const hint = `Add --apply --host ${deps.hostLabel} to write${given ? `, and keep ${given}` : ''}.`
    deps.log(rows.length > 0 ? `Dry run: would add ${rows.length}. ${hint}` : 'Dry run: nothing left to add.')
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
