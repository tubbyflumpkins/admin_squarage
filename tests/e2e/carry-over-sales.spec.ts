import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { planBuildTasks } from '@/orders/buildTasks'
import { numbersFor, type PaidLine } from '@/orders/numbers'
import { orderLabel } from '@/orders/order'
import { planSales, runCarryOver, type SaleSource } from '../../scripts/carryOver'
import { insertOrders, readSaleSource, saleDeps } from '../../scripts/carryOverDatabase'
import { E2E_SALE, deleteE2ESales, e2eDatabase as database, e2eDatabaseAddress } from './database'
import { PREFIX as ORDERS, callAction, makeOrder, ownRows, putSetting, readSetting, storedOrder } from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// The sales carry-over's own --apply path, run for real against the tests' database (e2eDatabase checks the
// host as the rest of the run does). No browser but for the last test, which sends one order write through
// the app.
//
// This is the one place a test writes the old tracker's tables (sales, sale_subtasks, products, collections,
// sale_channels), and only on the tests' own database: invented rows under ids starting "e2e-sale-", removed
// after each test, pass or fail, with everything carried from them (deleteE2ESales). The tests' database also
// holds a copy of the studio's real sales: the plan here is cut down to the invented rows before anything is
// written, so no real sale is ever carried by a test, and no real row is read into an assertion.
//
// Every name is invented and starts "E2E orders: carried ", so the orders' own clean-up (ownRows) takes the
// carried orders too, and puts the two settings back as it found them.
const PREFIX = `${ORDERS}carried `
ownRows()
test.beforeAll(deleteE2ESales)
test.afterEach(deleteE2ESales)

const id = (name: string) => `${E2E_SALE}${name}`
const SALES = [id('1'), id('2'), id('3'), id('4')]

/**
 * Four invented sales: two typed for one customer on one day (a fulfilled pair, the name in another case, one
 * at midnight UTC and one at local noon), a dead one with no channel, and one in progress with two subtasks.
 */
async function seed() {
  const sql = database()
  await sql.transaction([
    sql`insert into collections (id, name, color, available_colors) values (${id('tiled')}, ${`${PREFIX}Tiled`}, '#00ff00', ${JSON.stringify([{ value: '#00FF00', name: 'Green' }])}::jsonb)`,
    sql`insert into products (id, name, revenue, collection_id) values (${id('chuck')}, ${`${PREFIX}Chuck`}, 85000, ${id('tiled')}), (${id('harper')}, ${`${PREFIX}Harper`}, 45000, ${id('tiled')})`,
    sql`insert into sale_channels (id, name) values (${id('flea')}, ${`${PREFIX}Flea`})`,
    sql`insert into sales (id, name, product_id, revenue, selected_color, placement_date, delivery_method, channel_id, status, notes, created_at, updated_at) values
      (${SALES[0]}, ${`${PREFIX}Ada`}, ${id('chuck')}, 45000, '#00ff00', '2025-07-11 00:00:00', 'local', ${id('flea')}, 'fulfilled', ${`${PREFIX}a note`}, '2025-08-20 01:10:00', '2025-08-20 01:10:00'),
      (${SALES[1]}, ${` ${PREFIX.toUpperCase()}ADA `}, ${id('harper')}, 65000, null, '2025-07-11 19:00:00', 'local', ${id('flea')}, 'fulfilled', null, '2025-08-20 01:11:00', '2025-08-20 01:11:00'),
      (${SALES[2]}, ${`${PREFIX}Cy`}, ${id('chuck')}, 50000, null, '2025-07-21 00:00:00', 'local', null, 'dead', null, '2025-08-20 01:12:00', '2025-08-20 01:12:00'),
      (${SALES[3]}, ${`${PREFIX}Ben`}, ${id('chuck')}, 85000, null, '2026-12-05 20:00:00', 'shipping', ${id('flea')}, 'in_progress', null, '2026-12-05 22:00:00', '2026-12-05 22:00:00')`,
    sql`insert into sale_subtasks (id, sale_id, text, completed, created_at) values
      (${id('sub-1')}, ${SALES[0]}, ${`${PREFIX}sanded`}, true, '2025-08-20 01:10:00'),
      (${id('sub-2')}, ${SALES[2]}, ${`${PREFIX}call back`}, false, '2025-08-20 01:12:00'),
      (${id('sub-3')}, ${SALES[3]}, ${`${PREFIX}cut the top`}, true, '2026-12-05 22:01:00'),
      (${id('sub-4')}, ${SALES[3]}, ${`${PREFIX}order legs`}, false, '2026-12-05 22:02:00')`,
  ])
}

/** What the script read, cut down to this spec's invented sales. */
async function mine(): Promise<SaleSource> {
  const source = await readSaleSource(database())
  return { ...source, sales: source.sales.filter((sale) => sale.id.startsWith(E2E_SALE)) }
}

/** The script's run with its real database calls, its plan cut down to the invented sales, and its lines kept. */
async function run(args: string[]) {
  const lines: string[] = []
  const deps = {
    ...saleDeps(e2eDatabaseAddress()),
    source: '.env.local' as const,
    plan: async ({ owner }: { owner: string | null }) => planSales(await mine(), owner),
    log: (line: string) => lines.push(line),
  }
  const code = await runCarryOver('sales', 'carry-over-sales.ts', args, deps)
  return { code, out: lines.join('\n') }
}
/** --apply, naming the host label exactly as the script takes it. */
const apply = (more: string[] = []) => run(['--apply', '--host', saleDeps(e2eDatabaseAddress()).hostLabel, ...more])

const carried = () => database()`
  select o.id, o.number, o.source, o.customer_name as name, o.customer_email as email, o.delivery, o.address, o.channel, o.shipping_cents as shipping,
    o.tax_cents as tax, o.placed_day::text as placed, o.paid_day::text as paid, o.paid_via as via, o.due_day::text as due,
    to_char(o.cancelled_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as cancelled, o.legacy_sale_id as sale, o.project_id as project,
    p.name as project_name, p.notes
  from orders o join projects p on p.id = o.project_id where left(o.legacy_sale_id, ${E2E_SALE.length}) = ${E2E_SALE} order by o.number`
const itemsOf = (orderId: string) => database()`
  select title, collection, quantity, unit_cents as cents, from_stock as stock, state, task_id as task, legacy_sale_id as sale
  from order_items where order_id = ${orderId} order by position`
const tasksOf = (projectId: string) => database()`
  select id, title, owner_id as owner, due_day::text as due, to_char(completed_at at time zone 'UTC', 'YYYY-MM-DD HH24:MI') as done, repeat
  from tasks where project_id = ${projectId} order by title`
/** How many rows hang from the invented sales: orders, their projects, lines, and tasks. */
async function counts() {
  const [row] = await database()`
    select (select count(*)::int from orders where left(legacy_sale_id, ${E2E_SALE.length}) = ${E2E_SALE}) as orders,
      (select count(*)::int from order_items where left(legacy_sale_id, ${E2E_SALE.length}) = ${E2E_SALE}) as lines,
      (select count(*)::int from projects where left(notes, ${PREFIX.length}) = ${PREFIX} or left(name, 6) = 'Order ' and position(${PREFIX} in name) > 0) as projects,
      (select count(*)::int from tasks where position(${PREFIX} in title) > 0) as tasks`
  return row
}
const NOTHING = { orders: 0, lines: 0, projects: 0, tasks: 0 }

test('--apply carries the invented sales as three orders numbered in day order, each with its project, lines and tasks; again adds nothing', async () => {
  await seed()
  await putSetting('lead_time_days', '30')
  await putSetting('build_owner_id', admin.id)

  const first = await apply()
  expect(first.code, first.out).toBe(0)
  expect(first.out).toMatch(/^4 sales in 3 orders: 3 to add, 0 already carried, 0 skipped\.$/m)
  expect(first.out).toMatch(/^To add: 4 lines\. 1 delivered, 1 to make, 1 cancelled\. 1 build task, due 2027-01-04\. 2 to-dos from subtasks\.$/m)
  expect(first.out).toMatch(/Added 3\./)
  // Never a customer's name, a note or a subtask's text
  expect(first.out).not.toMatch(/Ada|ADA|Ben|Cy\b|a note|sanded|call back|cut the top|order legs/)

  const [pair, dead, open] = await carried()
  expect(await carried()).toHaveLength(3)
  // Numbered one after another, in the order of their days
  expect([dead.number, open.number]).toEqual([pair.number + 1, pair.number + 2])

  // The fulfilled pair: one order, two delivered lines, no task, the subtask under the note
  expect(pair).toMatchObject({
    source: 'legacy', name: `${PREFIX}Ada`, email: '', delivery: 'local_delivery', address: '', channel: `${PREFIX}Flea`, shipping: 0, tax: 0,
    placed: '2025-07-11', paid: '2025-07-11', via: null, due: '2025-08-10', cancelled: null, sale: SALES[0],
    project_name: orderLabel(pair.number, `${PREFIX}Ada`), notes: `${PREFIX}a note\n\n[x] ${PREFIX}sanded`,
  })
  expect(await itemsOf(pair.id)).toEqual([
    { title: `${PREFIX}Chuck, Green`, collection: `${PREFIX}Tiled`, quantity: 1, cents: 45000, stock: false, state: 'delivered', task: null, sale: SALES[0] },
    { title: `${PREFIX}Harper`, collection: `${PREFIX}Tiled`, quantity: 1, cents: 65000, stock: false, state: 'delivered', task: null, sale: SALES[1] },
  ])
  expect(await tasksOf(pair.project)).toEqual([])

  // The dead one: not paid, cancelled at noon UTC of its day, its line to build with no task
  expect(dead).toMatchObject({
    source: 'legacy', name: `${PREFIX}Cy`, delivery: 'local_delivery', channel: '', placed: '2025-07-21', paid: null, via: null, due: null,
    cancelled: '2025-07-21 12:00', sale: SALES[2], project_name: orderLabel(dead.number, `${PREFIX}Cy`), notes: `[ ] ${PREFIX}call back`,
  })
  expect(await itemsOf(dead.id)).toMatchObject([{ title: `${PREFIX}Chuck`, cents: 50000, state: 'to_build', task: null, sale: SALES[2] }])
  expect(await tasksOf(dead.project)).toEqual([])

  // The open one: paid, due a lead time later, its line pointing at its build task; each subtask a to-do
  expect(open).toMatchObject({
    source: 'legacy', name: `${PREFIX}Ben`, delivery: 'shipping', channel: `${PREFIX}Flea`, placed: '2026-12-05', paid: '2026-12-05', via: null,
    due: '2027-01-04', cancelled: null, sale: SALES[3], project_name: orderLabel(open.number, `${PREFIX}Ben`), notes: '',
  })
  const [line] = await itemsOf(open.id)
  expect(line).toMatchObject({ title: `${PREFIX}Chuck`, cents: 85000, state: 'building', sale: SALES[3] })
  expect(await tasksOf(open.project)).toEqual([
    { id: line.task, title: `Build ${PREFIX}Chuck`, owner: admin.id, due: '2027-01-04', done: null, repeat: null },
    { id: expect.any(String), title: `${PREFIX}cut the top`, owner: null, due: null, done: '2026-12-05 12:00', repeat: null },
    { id: expect.any(String), title: `${PREFIX}order legs`, owner: null, due: null, done: null, repeat: null },
  ])
  // Already what the build-task rule wants: nothing for the reconcile to make or remove
  for (const order of [pair, dead, open]) expect(planBuildTasks(await storedOrder(order.id)), order.sale).toEqual({ create: [], remove: [] })
  // Settings named someone: left as it was
  expect(await readSetting('build_owner_id')).toBe(admin.id)

  // The revenue the script printed is what Numbers' rule gives for the stored rows
  expect(first.out).toMatch(/^Revenue 2025: Jul \$1,100\. \$1,100 in all\.$/m)
  expect(first.out).toMatch(/^Revenue 2026: Dec \$850\. \$850 in all\.$/m)
  expect(first.out).toMatch(/^Revenue, every year: \$1,950\./m)
  const stored = (await database()`
    select o.paid_day::text as "paidDay", i.collection, o.channel, (i.quantity * i.unit_cents)::int as cents, o.id as "orderId"
    from order_items i join orders o on o.id = i.order_id
    where o.paid_day is not null and o.cancelled_at is null and left(o.legacy_sale_id, ${E2E_SALE.length}) = ${E2E_SALE}`) as PaidLine[]
  expect(numbersFor(2025, stored, []).months.map((m) => m.revenueCents)).toEqual([0, 0, 0, 0, 0, 0, 110000, 0, 0, 0, 0, 0])
  expect(numbersFor(2026, stored, []).months.map((m) => m.revenueCents)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 85000])

  const before = await counts()
  expect(before).toEqual({ orders: 3, lines: 4, projects: 3, tasks: 3 })
  const again = await apply()
  expect(again.code, again.out).toBe(0)
  expect(again.out).toMatch(/^4 sales in 3 orders: 0 to add, 3 already carried, 0 skipped\.$/m)
  expect(again.out).toMatch(/Nothing to add\./)
  expect(await counts()).toEqual(before)
  expect((await carried()).map((order) => order.id)).toEqual([pair.id, dead.id, open.id])
})

test('a batch whose last row the database refuses writes nothing: no order, project, line, task or setting', async () => {
  await seed()
  await putSetting('build_owner_id', admin.id)
  const rows = planSales(await mine(), null).lines.flatMap((line) => (line.row ? [line.row] : []))
  expect(rows).toHaveLength(3)
  // Nobody named now, so the batch's first statement would store the build tasks' owner as the setting
  await putSetting('build_owner_id', null)
  // Past the script's own checks: an amount the integer column cannot hold, so only the database refuses it
  const last = rows[2]
  const tooLarge = { ...last, items: last.items.map((item) => ({ ...item, unitCents: 3_000_000_000 })) }
  // The database's own refusal (22003, out of range for integer): every statement before it ran and was rolled back
  await expect(insertOrders(database(), [rows[0], rows[1], tooLarge])).rejects.toMatchObject({ code: '22003' })
  expect(await counts()).toEqual(NOTHING)
  expect(await readSetting('build_owner_id')).toBeNull()
})

test('with nobody picked for build tasks an open sale needs --owner, and a name two people share stops the run; a name that matches one is stored', async () => {
  await seed()
  await putSetting('build_owner_id', null)
  await expect(apply()).rejects.toThrow(/Settings names nobody for them\. Add --owner/)
  // The run's two users are "E2E Admin" and "E2E Creator": one first word, two people
  await expect(apply(['--owner', 'E2E'])).rejects.toThrow(/--owner "E2E" is the first name of two or more people\. Nothing written\./)
  expect(await counts()).toEqual(NOTHING)
  expect(await readSetting('build_owner_id')).toBeNull()

  // One match (the users stood in, since no E2E user has a first word of their own): the owner is stored with the orders.
  // Two plans made from the same read, as two runs started together would make them: each with ids of its own
  const source = { ...(await mine()), users: [{ id: admin.id, name: 'Builder' }] }
  const [rows, late] = [0, 1].map(() => planSales(source, 'builder').lines.flatMap((line) => (line.row ? [line.row] : [])))
  expect(await insertOrders(database(), rows)).toBe(3)
  expect(await readSetting('build_owner_id')).toBe(admin.id)
  const [, , open] = await carried()
  expect((await tasksOf(open.project)).filter((task) => task.title.startsWith('Build ')).map((task) => task.owner)).toEqual([admin.id])

  // The second plan's batch, after someone else was picked in Settings: every order was carried meanwhile, so
  // nothing is added, none of its projects is left behind, and the pick is not replaced
  const before = await counts()
  await putSetting('build_owner_id', creator.id)
  expect(await insertOrders(database(), late)).toBe(0)
  expect(await counts()).toEqual(before)
  expect(await database()`select count(*)::int as n from projects where id = any(${late.map((row) => row.project.id)})`).toEqual([{ n: 0 }])
  expect(await database()`select count(*)::int as n from tasks where id = any(${late.flatMap((row) => row.tasks.map((task) => task.id))})`).toEqual([{ n: 0 }])
  expect(await readSetting('build_owner_id')).toBe(creator.id)
})

test('a carried open order and a carried fulfilled order are unchanged by an order write through the app (its reconcile finds nothing to do)', async ({ page, context, baseURL }) => {
  await seed()
  await putSetting('build_owner_id', admin.id)
  expect((await apply()).code).toBe(0)
  const [pair, , open] = await carried()
  // Everything but the rows' updated_at: the order, its lines with their tasks' ids, and every task in its project
  const snapshot = async (orderId: string) => ({
    order: (await carried()).find((order) => order.id === orderId),
    lines: await itemsOf(orderId),
    tasks: await tasksOf(String((await database()`select project_id from orders where id = ${orderId}`)[0].project_id)),
  })
  await context.addCookies([await sessionCookie(admin, baseURL)])
  for (const order of [open, pair]) {
    const before = await snapshot(order.id)
    // The due day saved as it is: an ordinary order write, the lock, the statement and the reconcile
    expect(await callAction(page, baseURL, `/orders/${order.id}`, 'orders/actions.ts', 'setOrderDueDay', { id: order.id, dueDay: order.due })).toContain('"ok":true')
    expect(await snapshot(order.id), order.sale).toEqual(before)
    expect(planBuildTasks(await storedOrder(order.id))).toEqual({ create: [], remove: [] })
  }
  // The open order still has its one build task and its two to-dos; the fulfilled one still has none
  expect(await tasksOf(open.project)).toHaveLength(3)
  expect(await tasksOf(pair.project)).toEqual([])
})

/** How many orders carry a legacy sale id that is not this spec's: the undo statements would take those too. */
async function carriedByOthers(): Promise<number> {
  const [row] = await database()`select count(*)::int as n from orders where legacy_sale_id is not null and left(legacy_sale_id, ${E2E_SALE.length}) <> ${E2E_SALE}`
  return Number(row.n)
}

test("the runbook's undo statements take out everything carried from a sale, and nothing made in the app", async () => {
  // First, before anything is made: the undo takes every order with a legacy sale id, so the tests' database
  // must hold none but this spec's own (ids starting "e2e-sale-"). Were there one, the test stops here and the
  // statements are never run
  expect(await carriedByOthers()).toBe(0)
  await seed()
  await putSetting('build_owner_id', admin.id)
  expect((await apply()).code).toBe(0)
  expect(await counts()).toEqual({ orders: 3, lines: 4, projects: 3, tasks: 3 })
  // An order made by hand, with a to-do in its project: no legacy id, so the undo must leave it
  const byHand = await makeOrder(`${PREFIX}by hand`)
  await database()`insert into tasks (id, title, project_id) values (${crypto.randomUUID()}, ${`${ORDERS}kept to-do`}, ${byHand.projectId})`

  // The statements as the carry-over skill gives them: the block that hangs from legacy_sale_id, run together in its order.
  // On the tests' database the only rows with a legacy_sale_id are this spec's: checked above, and again here
  const skill = readFileSync('.claude/skills/carry-over/SKILL.md', 'utf8')
  const block = [...skill.matchAll(/```sql\n([\s\S]*?)```/g)].map((match) => match[1]).find((sql) => sql.includes('legacy_sale_id'))
  const statements = (block ?? '').split(';').map((one) => one.trim()).filter(Boolean)
  expect(statements.map((one) => one.split(/\s+/).slice(0, 3).join(' '))).toEqual(['delete from tasks', 'delete from order_items', 'with gone as'])
  expect(await carriedByOthers()).toBe(0)
  const sql = database()
  await sql.transaction(statements.map((one) => sql.query(one)))

  expect(await counts()).toEqual({ orders: 0, lines: 0, projects: 1, tasks: 0 })
  expect(await database()`select count(*)::int as n from tasks where project_id = ${byHand.projectId}`).toEqual([{ n: 1 }])
  expect(await database()`select count(*)::int as n from orders o join projects p on p.id = o.project_id where o.id = ${byHand.id}`).toEqual([{ n: 1 }])
  // The old rows are untouched, and a run after the undo would carry them again
  expect((await run([])).out).toMatch(/^4 sales in 3 orders: 3 to add, 0 already carried, 0 skipped\.$/m)
})
