/**
 * Fills what migration 0006 added to orders, for the orders made before it: the step each has reached, read
 * from its lines and shipments (scripts/backfillOrderSteps.ts), with the days that are known; a receipt link
 * (status_token) for each order that has none; and each order's project named as the order is now
 * (projectNameOf). A dry run unless `--apply`.
 *
 *   npx tsx scripts/backfill-order-steps.ts                          dry run: the counts
 *   npx tsx scripts/backfill-order-steps.ts --list                   the same, and each order to set, by number
 *   npx tsx scripts/backfill-order-steps.ts --apply --host <label>   write, naming the label the dry run printed
 *   ... --production                                                 production: refused unless DATABASE_URL came from the command's environment
 *   ... --e2e                                                        the tests' own database (E2E_DATABASE_URL), as the migration runner's --e2e
 *
 * Prints the database's host label, counts, order numbers, steps and days: never a customer's name, email or
 * address, and never a token. An order that holds a step is left as it is, and so is one that has a link, so
 * running twice changes nothing the second time. The writes are one transaction: step, step_days and
 * status_token of orders (each only where still empty), and name of the orders' projects. Lines, tasks and
 * updated_at are not touched.
 */
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { neon } from '@neondatabase/serverless'
import { config } from 'dotenv'
import { PgDialect } from 'drizzle-orm/pg-core'
import { STUDIO_TIME_ZONE, type Day } from '@/kit/days'
import type { Delivery, ItemState } from '@/orders/order'
import { projectNameOf } from '@/orders/statements'
import { newStatusToken } from '@/store/checkout'
import { planSteps, summaryLines, type StepRows } from './backfillOrderSteps'
import { productionCheck } from './backfillPhotoOptions'
import { RunnerError, databaseLabel, requireHostForApply, safeErrorLine } from './migrations'

const day = (value: unknown): Day | null => (value === null || value === undefined ? null : (String(value) as Day))

async function main(): Promise<number> {
  // Set before .env.local is read (dotenv never overrides it): the connection came from this command's environment
  const source = process.env.DATABASE_URL ? 'environment' : '.env.local'
  config({ path: join(fileURLToPath(new URL('..', import.meta.url)), '.env.local'), quiet: true })
  const args = process.argv.slice(2)
  // The tests' own database, by the migration runner's flag: never production's, whatever else is said
  const e2e = args.includes('--e2e')
  if (e2e && args.includes('--production')) throw new RunnerError('--e2e and --production together. Nothing read. Pick one.')
  const variable = e2e ? 'E2E_DATABASE_URL' : 'DATABASE_URL'
  const caution = e2e ? null : productionCheck(args, source)
  const label = databaseLabel(process.env[variable], variable)
  console.log(`Database: ${label}. ${args.includes('--apply') ? 'APPLY: this run writes to it.' : 'Dry run, nothing will be written.'}`)
  if (caution) console.log(caution)
  requireHostForApply(args, label)
  const sql = neon(process.env[variable] as string)
  // The order's project's name as the app writes it now, in SQL: the customer's name never leaves the database
  const name = new PgDialect().sqlToQuery(projectNameOf('o')).sql
  const misnamed = `from projects p join orders o on o.project_id = p.id where p.name is distinct from ${name}`
  const [orders, items, shipments, renamed] = await Promise.all([
    sql`select id, number, delivery, paid_day is not null as paid, step, status_token is not null as has_token from orders order by number`,
    sql`select it.order_id, it.from_stock, it.state, to_char(t.completed_at at time zone ${STUDIO_TIME_ZONE}, 'YYYY-MM-DD') as built_day
        from order_items it left join tasks t on t.id = it.task_id`,
    sql`select order_id, status, to_char(shipped_at at time zone ${STUDIO_TIME_ZONE}, 'YYYY-MM-DD') as shipped_day,
          to_char(delivered_at at time zone ${STUDIO_TIME_ZONE}, 'YYYY-MM-DD') as delivered_day
        from shipments`,
    sql.query(`select count(*)::int as n ${misnamed}`),
  ])
  const rows: StepRows = {
    orders: orders.map((o) => ({ id: String(o.id), number: Number(o.number), delivery: String(o.delivery) as Delivery, paid: o.paid === true, step: o.step === null ? null : String(o.step), hasToken: o.has_token === true })),
    items: items.map((i) => ({ orderId: String(i.order_id), fromStock: i.from_stock === true, state: String(i.state) as ItemState, builtDay: day(i.built_day) })),
    shipments: shipments.map((s) => ({ orderId: String(s.order_id), status: String(s.status), shippedDay: day(s.shipped_day), deliveredDay: day(s.delivered_day) })),
  }
  const plan = planSteps(rows)
  const toRename = Number(renamed[0]?.n ?? 0)
  for (const line of summaryLines(plan, toRename, args.includes('--list'))) console.log(line)
  if (!args.includes('--apply')) {
    console.log(`Dry run: nothing was written. Add --apply --host ${label} to write.`)
    return 0
  }
  if (plan.updates.length === 0 && plan.needToken.length === 0 && toRename === 0) {
    console.log('Nothing to write.')
    return 0
  }
  await sql.transaction([
    ...plan.updates.map((u) => sql`update orders set step = ${u.step}, step_days = ${JSON.stringify(u.stepDays)}::jsonb where id = ${u.id} and step is null`),
    ...plan.needToken.map((id) => sql`update orders set status_token = ${newStatusToken()} where id = ${id} and status_token is null`),
    sql.query(`update projects set name = ${name}, updated_at = now() from orders o where o.project_id = projects.id and projects.name is distinct from ${name}`),
  ])
  console.log(`Wrote ${plan.updates.length} steps, ${plan.needToken.length} receipt links and ${toRename} project names.`)
  return 0
}

main().then(
  (code) => process.exit(code),
  (error) => {
    if (error instanceof RunnerError) console.error(error.message)
    else console.error(safeErrorLine(error, 'backfill-order-steps failed'))
    process.exit(1)
  },
)
