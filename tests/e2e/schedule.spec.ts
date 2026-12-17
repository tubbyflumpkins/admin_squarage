import { expect, test, type Page } from '@playwright/test'
import { addDays, formatDay, todayInStudio, type Day } from '@/kit/days'
import { planBuildTasks } from '@/orders/buildTasks'
import { ITEM_STATES, orderNumber } from '@/orders/order'
import { stateAfterTask, stateProblem, taskAfterState } from '@/orders/rules'
import { lockOrder, orderWrite, payOrder, reconcileBuildTasks, setLineState } from '@/orders/statements'
import { e2eDatabase as database } from './database'
import {
  CHAIRS_TASK, CHUCK_TASK, PREFIX, addShapedLines, addTwoLines, callAction, card, errorsOf, expectSettled, holdOrder, linesOf, makeOrder, ownRows,
  send, storedOrder, tasksIn, whileOrderLocked,
} from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// The Schedule, the To build card, and the rule under both: a line's state and its build task follow each
// other, whichever side is clicked. The rows are the order specs' ("E2E orders: …", cleaned up by ./orders).
ownRows()

const CHUCK = `${PREFIX}Chuck`
const CHAIRS = `${PREFIX}Mateo chair`

/**
 * A paid order with two lines to make (one Chuck, four Mateo chairs), paid through the paying transaction
 * itself, so each line has its build task, owned by `ownerId`.
 */
async function paidOrder(name: string, opts: { ownerId?: string | null; paidDay?: Day; dueDay?: Day } = {}) {
  const customer = `${PREFIX}${name}`
  const order = await makeOrder(customer)
  const [chuck, chairs] = await addTwoLines(order.id)
  const paidDay = opts.paidDay ?? todayInStudio()
  const dueDay = opts.dueDay ?? addDays(paidDay, 30)
  await send(orderWrite(order.id, payOrder({ id: order.id, paidDay, paidVia: 'cash', dueDay }), opts.ownerId ?? null))
  const [first, second] = await linesOf(order.id)
  return { order, customer, chuck, chairs, chuckTask: String(first.task), chairsTask: String(second.task), paidDay, dueDay }
}

/** An order action and a task action, called the way the pages call them, as whoever the context's cookie names. */
const orderAct = (page: Page, baseURL: string | undefined, name: string, input: unknown) => callAction(page, baseURL, '/orders/schedule', 'orders/actions.ts', name, input)
const taskAct = (page: Page, baseURL: string | undefined, name: string, input: unknown) => callAction(page, baseURL, '/', 'tasks/actions.ts', name, input)

/** A group of the Schedule's list, and a line's row in it. */
const group = (page: Page, label: 'To make' | 'Delivered') => page.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: label, exact: true }) })
const stateOf = (item: string, order: { number: number }) => `State of ${item}, order ${orderNumber(order.number)}`
const stepOfOrder = async (orderId: string) => (await database()`select step from orders where id = ${orderId}`)[0].step as string | null

test('a line and its build task follow each other: ticked on Home it is Built on the Schedule, set back to Building its task is open again; the order is Built once every line is, and Delivered from the list delivers every line', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const today = todayInStudio()
  // Paid forty days ago and due ten days ago: late, so its lines lead the list and the card
  const paidDay = addDays(today, -40)
  const dueDay = addDays(today, -10)
  const { order, customer, chuckTask } = await paidOrder('Schedule Sarah', { ownerId: admin.id, paidDay, dueDay })

  // Home: the To build card names each line, whose it is and when it is due; a row opens the order, the title the Schedule
  await page.goto('/')
  const toBuild = card(page, 'To build')
  await expect(toBuild.getByRole('link', { name: 'To build', exact: true })).toHaveAttribute('href', '/orders/schedule')
  for (const item of [CHUCK, `4 × ${CHAIRS}`]) {
    const row = toBuild.getByRole('row').filter({ hasText: item })
    await expect(row.getByRole('link', { name: item, exact: true })).toHaveAttribute('href', `/orders/${order.id}`)
    await expect(row).toContainText(customer)
    await expect(row.getByText(formatDay(dueDay, today), { exact: true })).toHaveClass(/text-squarage-red/)
  }

  // The build task ticked on Home: the line is ready, and leaves the card
  await page.getByRole('checkbox', { name: CHUCK_TASK }).click()
  await expect.poll(async () => (await linesOf(order.id))[0].state).toBe('ready')
  await expect(toBuild.getByRole('row').filter({ hasText: CHUCK })).toHaveCount(0)

  // The Schedule: the line reads Built, with whose it is, bought on and its build-by day. Past its day, only the line
  // still to build is in the overdue colour
  await page.goto('/orders/schedule')
  await expect(page.getByRole('heading', { level: 1, name: 'Orders' })).toBeVisible()
  const toMake = group(page, 'To make')
  const chuckRow = toMake.getByRole('row').filter({ hasText: CHUCK })
  const chairsRow = toMake.getByRole('row').filter({ hasText: `4 × ${CHAIRS}` })
  await expect(chuckRow.getByLabel(stateOf(CHUCK, order), { exact: true })).toHaveValue('ready')
  await expect(chuckRow.getByRole('link', { name: customer, exact: true })).toHaveAttribute('href', `/orders/${order.id}`)
  await expect(chuckRow).toContainText(formatDay(paidDay, today))
  await expect(chuckRow.getByText(formatDay(dueDay, today), { exact: true })).not.toHaveClass(/text-squarage-red/)
  await expect(chairsRow.getByLabel(stateOf(`4 × ${CHAIRS}`, order), { exact: true })).toHaveValue('to_build')
  await expect(chairsRow.getByText(formatDay(dueDay, today), { exact: true })).toHaveClass(/text-squarage-red/)

  // Set back to Building: the same task is open again, in the to-do list
  await chuckRow.getByLabel(stateOf(CHUCK, order), { exact: true }).selectOption('building')
  await expect.poll(async () => (await linesOf(order.id))[0]).toMatchObject({ state: 'building', task: chuckTask, done: false })
  await page.goto('/')
  await expect(page.getByRole('checkbox', { name: CHUCK_TASK })).toBeVisible()
  await expect(toBuild.getByRole('row').filter({ hasText: CHUCK })).toHaveCount(1)

  // Built on the Schedule: the task is finished again. Delivered is not picked here: it is the order's step
  await page.goto('/orders/schedule')
  expect(await chuckRow.getByLabel(stateOf(CHUCK, order), { exact: true }).locator('option').allTextContents()).toEqual(['To build', 'Building', 'Built'])
  await chuckRow.getByLabel(stateOf(CHUCK, order), { exact: true }).selectOption('ready')
  await expect.poll(async () => (await linesOf(order.id))[0]).toMatchObject({ state: 'ready', task: chuckTask, done: true })
  // one build task for each line still: nothing was made twice
  expect(await tasksIn(order.projectId)).toHaveLength(2)
  // one line of two built: the order is In production
  expect(await stepOfOrder(order.id)).toBe('in_production')

  // The other line built too: the order is Built by itself, and the list has it under Built
  await chairsRow.getByLabel(stateOf(`4 × ${CHAIRS}`, order), { exact: true }).selectOption('ready')
  await expect.poll(() => stepOfOrder(order.id)).toBe('built')
  await page.goto('/orders')
  const listRow = (label: string) => page.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: label, exact: true }) }).getByRole('row').filter({ hasText: customer })
  await expect(listRow('Built')).toHaveCount(1)

  // Delivered, picked in the list's own row: every line is delivered, and the order leaves Open for Done
  await listRow('Built').getByLabel(`Status of order ${orderNumber(order.number)}`, { exact: true }).selectOption('delivered')
  await expect.poll(async () => (await linesOf(order.id)).map((line) => [line.state, line.done])).toEqual([['delivered', true], ['delivered', true]])
  await expect(page.getByRole('row').filter({ hasText: customer })).toHaveCount(0)
  await page.goto('/orders?tab=done')
  await expect(page.getByRole('row').filter({ hasText: customer })).toHaveCount(1)

  // The Schedule: both lines under Delivered, each saying so in words, with nothing to pick
  await page.goto('/orders/schedule')
  const delivered = group(page, 'Delivered')
  await expect(delivered.getByRole('row').filter({ hasText: customer })).toHaveCount(2)
  await expect(delivered.getByRole('row').filter({ hasText: customer }).getByRole('combobox')).toHaveCount(0)
  await expect(toMake.getByRole('row').filter({ hasText: customer })).toHaveCount(0)
  expect(errors).toEqual([])
})

test("a creator's Home has no To build card and the Schedule is not theirs; ticking a build task given to them still moves the line", async ({ page, context, baseURL }) => {
  const { order, chuck, chuckTask } = await paidOrder('Schedule creator', { ownerId: creator.id })
  await context.addCookies([await sessionCookie(creator, baseURL)])

  await page.goto('/')
  await expect(page.getByRole('heading', { level: 3, name: 'My to-do' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 3, name: 'This week' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 3, name: 'To build' })).toHaveCount(0)
  await expect(page.getByRole('link', { name: 'To build' })).toHaveCount(0)
  await page.goto('/orders/schedule')
  await expect(page).toHaveURL(`${baseURL}/`)
  expect(await orderAct(page, baseURL, 'setItemState', { id: chuck, state: 'ready' })).toContain('You cannot do that.')
  expect((await linesOf(order.id))[0]).toMatchObject({ state: 'to_build', done: false })

  // The tick is theirs, and the line follows it both ways
  await page.getByRole('checkbox', { name: CHUCK_TASK }).click()
  await expect.poll(async () => (await linesOf(order.id))[0]).toMatchObject({ state: 'ready', done: true })
  expect(await taskAct(page, baseURL, 'reopenTask', { id: chuckTask })).toContain('"ok":true')
  expect((await linesOf(order.id))[0]).toMatchObject({ state: 'building', task: chuckTask, done: false })
})

test('the Schedule lists the lines of paid orders by due day, then order number; never an unpaid or a cancelled order; a line from stock is there to deliver, with nothing to pick', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const today = todayInStudio()
  // Made first and due later; made second and due sooner; made third and due with the first
  const later = await paidOrder('Schedule due later', { dueDay: addDays(today, 5) })
  const sooner = await paidOrder('Schedule due sooner', { dueDay: addDays(today, 2) })
  const tied = await paidOrder('Schedule tied on the day', { dueDay: addDays(today, 5) })
  const unpaid = await makeOrder(`${PREFIX}Schedule unpaid`)
  const [unpaidLine] = await addTwoLines(unpaid.id)
  const cancelled = await paidOrder('Schedule cancelled')
  expect(await orderAct(page, baseURL, 'cancelOrder', { id: cancelled.order.id })).toContain('"ok":true')
  // The first order's chairs come from stock: ready, with no build task
  expect(await orderAct(page, baseURL, 'updateOrderItem', { id: later.chairs, title: CHAIRS, collection: '', quantity: 4, unitCents: 20_000, fromStock: true })).toContain('"ok":true')

  await page.goto('/orders/schedule')
  const toMake = group(page, 'To make')
  await expect(toMake.getByRole('row').filter({ hasText: sooner.customer })).toHaveCount(2)
  const customers = (await toMake.locator('[data-list-cell="customer"]').allTextContents()).filter((name) => name.startsWith(PREFIX))
  expect(customers).toEqual([sooner.customer, sooner.customer, later.customer, later.customer, tied.customer, tied.customer])
  await expect(page.getByText(`${PREFIX}Schedule unpaid`)).toHaveCount(0)
  await expect(page.getByText(cancelled.customer)).toHaveCount(0)

  // From stock: a quiet pill, the word Ready, and nothing to pick (there is nothing to build)
  const stockRow = toMake.getByRole('row').filter({ hasText: later.customer }).filter({ hasText: CHAIRS })
  await expect(stockRow.getByText('From stock', { exact: true })).toBeVisible()
  await expect(stockRow.getByText('Ready', { exact: true })).toBeVisible()
  await expect(stockRow.getByRole('combobox')).toHaveCount(0)
  const otherRow = toMake.getByRole('row').filter({ hasText: later.customer }).filter({ hasText: CHUCK })
  await expect(otherRow.getByText('From stock', { exact: true })).toHaveCount(0)
  expect(await otherRow.getByLabel(stateOf(CHUCK, later.order), { exact: true }).locator('option').allTextContents()).toEqual(['To build', 'Building', 'Built'])
  // The same item on several orders here: each select is named for its own order, so no two share a name
  for (const each of [sooner, later, tied]) await expect(page.getByLabel(stateOf(CHUCK, each.order), { exact: true })).toHaveCount(1)

  // Called straight: each refusal in its own words, and nothing moves
  for (const state of ['to_build', 'building']) expect(await orderAct(page, baseURL, 'setItemState', { id: later.chairs, state })).toContain('This item is from stock.')
  expect(await orderAct(page, baseURL, 'setItemState', { id: unpaidLine, state: 'ready' })).toContain('This order is not paid yet.')
  expect(await orderAct(page, baseURL, 'setItemState', { id: cancelled.chuck, state: 'ready' })).toContain('This order is cancelled.')
  expect(await orderAct(page, baseURL, 'setItemState', { id: crypto.randomUUID(), state: 'ready' })).toContain('That item is gone.')
  expect((await linesOf(later.order.id))[1]).toMatchObject({ state: 'ready', from_stock: true, task: null })
  expect((await linesOf(unpaid.id))[0]).toMatchObject({ state: 'to_build', task: null })
  expect((await linesOf(cancelled.order.id))[0]).toMatchObject({ state: 'to_build', task: null })

  // Delivered from stock: no task to finish, the state alone
  expect(await orderAct(page, baseURL, 'setItemState', { id: later.chairs, state: 'delivered' })).toContain('"ok":true')
  expect((await linesOf(later.order.id))[1]).toMatchObject({ state: 'delivered', from_stock: true, task: null })
})

test('set back to build, a line whose task was finished gets that task reopened and no second; a line with no task that now has to be made gets one', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { order, chuck, chairs, chuckTask, dueDay } = await paidOrder('Schedule set back')
  const set = (id: string, state: string) => orderAct(page, baseURL, 'setItemState', { id, state })
  const stock = (fromStock: boolean) => orderAct(page, baseURL, 'updateOrderItem', { id: chairs, title: CHAIRS, collection: '', quantity: 4, unitCents: 20_000, fromStock })

  // Ready finishes the task; To build reopens the same one. The reconcile that follows finds the line has its task
  expect(await set(chuck, 'ready')).toContain('"ok":true')
  expect((await linesOf(order.id))[0]).toMatchObject({ state: 'ready', task: chuckTask, done: true })
  expect(await set(chuck, 'to_build')).toContain('"ok":true')
  expect((await linesOf(order.id))[0]).toMatchObject({ state: 'to_build', task: chuckTask, done: false })
  expect(await tasksIn(order.projectId)).toHaveLength(2)
  expectSettled(await storedOrder(order.id))

  // The chairs: from stock (no task), delivered, then not from stock after all (still delivered, still no task).
  // Set back to Building, the line has to be made and has no task: the reconcile makes it one
  expect(await stock(true)).toContain('"ok":true')
  expect(await set(chairs, 'delivered')).toContain('"ok":true')
  expect(await stock(false)).toContain('"ok":true')
  expect((await linesOf(order.id))[1]).toMatchObject({ state: 'delivered', from_stock: false, task: null })
  expect(await set(chairs, 'building')).toContain('"ok":true')
  expect((await linesOf(order.id))[1]).toMatchObject({ state: 'building', title: CHAIRS_TASK, due: dueDay, done: false })
  expect(await tasksIn(order.projectId)).toHaveLength(2)
  expectSettled(await storedOrder(order.id))
})

// While a build task is finished, the order's due day and the line's title and quantity can change, and a finished
// task keeps its own. Reopened from either side, it takes both as they are now, in the reopen itself.
for (const side of ['the Schedule', 'the to-do list'] as const) {
  test(`reopened from ${side}, a build task is titled for its line and due on the order's day as they are now, not as when it was finished`, async ({ page, context, baseURL }) => {
    await context.addCookies([await sessionCookie(admin, baseURL)])
    const { order, chairs, chairsTask, dueDay } = await paidOrder(`Schedule reopened from ${side}`)
    const later = addDays(dueDay, 9)
    const CHAIRS_NOW = `${CHAIRS}, oak`

    // Finished, then the day moved and the line renamed and recounted: the finished task keeps what it had
    expect(await orderAct(page, baseURL, 'setItemState', { id: chairs, state: 'ready' })).toContain('"ok":true')
    expect(await orderAct(page, baseURL, 'setOrderDueDay', { id: order.id, dueDay: later })).toContain('"ok":true')
    expect(await orderAct(page, baseURL, 'updateOrderItem', { id: chairs, title: CHAIRS_NOW, collection: '', quantity: 6, unitCents: 20_000, fromStock: false })).toContain('"ok":true')
    expect((await linesOf(order.id))[1]).toMatchObject({ state: 'ready', task: chairsTask, done: true, title: CHAIRS_TASK, due: dueDay })

    if (side === 'the Schedule') expect(await orderAct(page, baseURL, 'setItemState', { id: chairs, state: 'building' })).toContain('"ok":true')
    else expect(await taskAct(page, baseURL, 'reopenTask', { id: chairsTask })).toContain('"ok":true')

    // The same task, open, naming what the line is now and due when the order is now
    expect((await linesOf(order.id))[1]).toMatchObject({ state: 'building', task: chairsTask, done: false, title: `Build 6 × ${CHAIRS_NOW}`, due: later })
    expect(await tasksIn(order.projectId)).toHaveLength(2)
    expectSettled(await storedOrder(order.id))
  })
}

test('a task no line points at is reopened with the title and day it had', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const plain = crypto.randomUUID()
  const title = `${PREFIX}send the invoice`
  const due = addDays(todayInStudio(), 3)
  await database()`insert into tasks (id, title, due_day, completed_at) values (${plain}, ${title}, ${due}, now())`
  expect(await taskAct(page, baseURL, 'reopenTask', { id: plain })).toContain('"ok":true')
  expect(await database()`select title, due_day::text as due, completed_at is not null as done from tasks where id = ${plain}`).toEqual([{ title, due, done: false }])
})

test('a finished build task is not reopened once its line is from stock or its order is cancelled, nor an open one ticked on a cancelled order: each says why and nothing changes', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { order, chuck, chairs, chuckTask, chairsTask } = await paidOrder('Schedule refused')
  for (const task of [chuckTask, chairsTask]) expect(await taskAct(page, baseURL, 'completeTask', { id: task })).toContain('"ok":true')
  expect((await linesOf(order.id)).map((line) => [line.state, line.done])).toEqual([['ready', true], ['ready', true]])

  // The chairs marked From stock after they were built: the finished task stays, and stays finished
  expect(await orderAct(page, baseURL, 'updateOrderItem', { id: chairs, title: CHAIRS, collection: '', quantity: 4, unitCents: 20_000, fromStock: true })).toContain('"ok":true')
  expect(await taskAct(page, baseURL, 'reopenTask', { id: chairsTask })).toContain('This item is from stock. It has no build task.')
  expect((await linesOf(order.id))[1]).toMatchObject({ state: 'ready', from_stock: true, task: chairsTask, done: true })

  // Cancelled: the other finished task is not reopened either
  expect(await orderAct(page, baseURL, 'cancelOrder', { id: order.id })).toContain('"ok":true')
  expect(await taskAct(page, baseURL, 'reopenTask', { id: chuckTask })).toContain('This order is cancelled.')
  expect(await taskAct(page, baseURL, 'reopenTask', { id: chairsTask })).toContain('This order is cancelled.')
  expect((await linesOf(order.id)).map((line) => [line.state, line.done])).toEqual([['ready', true], ['ready', true]])
  expectSettled(await storedOrder(order.id))

  // An open build task on a cancelled order should not exist (cancel removes them). Put there by hand, it is not ticked
  await database()`update tasks set completed_at = null, updated_at = now() where id = ${chuckTask}`
  expect(await taskAct(page, baseURL, 'completeTask', { id: chuckTask })).toContain('This order is cancelled.')
  expect((await linesOf(order.id))[0]).toMatchObject({ state: 'ready', done: false })
  expect(await orderAct(page, baseURL, 'setItemState', { id: chuck, state: 'delivered' })).toContain('This order is cancelled.')
})

test('ticked or reopened from the to-do list, a line ends in the state stateAfterTask says: every state, both ways, on a real database', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const sql = database()
  const today = todayInStudio()
  const dueDay = addDays(today, 30)
  const order = await makeOrder(`${PREFIX}Schedule task rule`)
  await sql`update orders set paid_day = ${today}, paid_via = 'cash', due_day = ${dueDay} where id = ${order.id}`
  // A line in each state for each event: its build task open to be ticked, finished to be reopened
  const cases = ITEM_STATES.flatMap((state) => (['completed', 'reopened'] as const).map((event) => ({ state, event }))).map((shape, position) => ({
    ...shape, position, id: crypto.randomUUID(), taskId: crypto.randomUUID(), title: `${PREFIX}${position} ${shape.state} ${shape.event}`,
  }))
  await sql.query(
    `insert into tasks (id, title, project_id, due_day, completed_at)
     select x."taskId", 'Build ' || x.title, $2, $3::date, case when x.event = 'reopened' then now() end from jsonb_to_recordset($1::jsonb) as x("taskId" text, title text, event text)`,
    [JSON.stringify(cases), order.projectId, dueDay],
  )
  await sql.query(
    `insert into order_items (id, order_id, position, title, quantity, unit_cents, state, task_id)
     select x.id, $2, x.position, x.title, 1, 100, x.state, x."taskId" from jsonb_to_recordset($1::jsonb) as x(id text, position int, title text, state text, "taskId" text)`,
    [JSON.stringify(cases), order.id],
  )

  for (const line of cases) {
    expect(await taskAct(page, baseURL, line.event === 'completed' ? 'completeTask' : 'reopenTask', { id: line.taskId })).toContain('"ok":true')
  }
  const after = await linesOf(order.id)
  expect(after.map((line, at) => [cases[at].title, line.state, line.done])).toEqual(
    cases.map((line) => [line.title, stateAfterTask(line.state, line.event), line.event === 'completed']),
  )
  // each line still has the task it had, and no other task was made or removed
  expect(after.map((line) => line.task)).toEqual(cases.map((line) => line.taskId))
  expect(await tasksIn(order.projectId)).toHaveLength(cases.length)
  expectSettled(await storedOrder(order.id))
})

test('set from the Schedule, a line and its build task end as taskAfterState and the reconcile say: every line shape set to every state, on a real database', async () => {
  const sql = database()
  const today = todayInStudio()
  const dueDay = addDays(today, 30)
  let reopened = 0
  let finished = 0
  let made = 0
  for (const target of ITEM_STATES) {
    const order = await makeOrder(`${PREFIX}Schedule state rule ${target}`)
    await sql`update orders set paid_day = ${today}, paid_via = 'cash', due_day = ${dueDay} where id = ${order.id}`
    // from stock or not, in each state, with no task, an open one, a finished one
    await addShapedLines(order)
    const before = await storedOrder(order.id)

    // one transaction, as the action sends it, with every line's write in it: the lock, the writes, the reconcile
    const answers = await send([lockOrder(order.id), ...before.items.map((item) => setLineState(item.id, target)), ...reconcileBuildTasks(order.id, null)])
    const after = await storedOrder(order.id)

    // What the write should leave: the state, unless the line is from stock and the state is not one it takes;
    // its task, if it has one, finished or open as the state says. Then the reconcile, from those rows
    const moved = before.items.map((item) => {
      const taken = stateProblem(item, target) === null
      return { ...item, taken, state: taken ? target : item.state, taskOpen: taken && item.taskId !== null ? taskAfterState(target) === 'open' : item.taskOpen }
    })
    const plan = planBuildTasks({ paid: true, cancelled: false, dueDay, items: moved })
    for (const [at, was] of moved.entries()) {
      const now = after.items[at]
      const what = `${target}: ${was.title}`
      expect([what, Number(answers[at + 1][0].moved)]).toEqual([what, was.taken ? 1 : 0])
      expect([what, now.state, now.fromStock]).toEqual([what, was.state, was.fromStock])
      const planned = plan.create.find((task) => task.itemId === was.id)
      if (was.taskId !== null && plan.remove.includes(was.taskId)) expect([what, now.taskId]).toEqual([what, null])
      else if (planned) expect([what, now.taskId === null, now.taskOpen, now.taskTitle, now.taskDue]).toEqual([what, false, true, planned.title, planned.dueDay])
      // a line that had a task keeps that one, whatever became of it: it never gets a second
      else expect([what, now.taskId, now.taskOpen]).toEqual([what, was.taskId, was.taskOpen])
      if (was.taken && was.taskId !== null && before.items[at].taskOpen === false && was.taskOpen) reopened += 1
      if (was.taken && was.taskId !== null && before.items[at].taskOpen === true && !was.taskOpen) finished += 1
    }
    expect(after.tasks).toBe(before.tasks - plan.remove.length + plan.create.length)
    expect(planBuildTasks(after)).toEqual({ create: [], remove: [] })
    made += plan.create.length
  }
  // the table reached each half of the rule: tasks reopened, tasks finished, and lines with none given one
  expect([reopened > 0, finished > 0, made > 0]).toEqual([true, true, true])
})

test('on the order page a paid order\'s items say where each stands, and a line delivered by mistake is set back to Ready in its dialog', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const { order, chuck, chuckTask } = await paidOrder('State on the order', { ownerId: admin.id })
  // Delivered, as the Schedule sets it: its build task is finished with it
  expect(await orderAct(page, baseURL, 'setItemState', { id: chuck, state: 'delivered' })).toContain('"ok":true')
  expect((await linesOf(order.id)).map((line) => [line.state, line.done])).toEqual([['delivered', true], ['to_build', false]])

  // The Items card says where each line stands
  await page.goto(`/orders/${order.id}`)
  const items = card(page, 'Items')
  await expect(items.getByRole('columnheader', { name: 'State' })).toBeVisible()
  const chuckRow = items.getByRole('row').filter({ hasText: CHUCK })
  await expect(chuckRow.getByText('Delivered', { exact: true })).toBeVisible()
  await expect(items.getByRole('row').filter({ hasText: CHAIRS }).getByText('To build', { exact: true })).toBeVisible()

  // Its dialog has the state. Set back to Ready it saves as it is picked, and the dialog stays
  await items.getByRole('button', { name: new RegExp(`^${CHUCK}`) }).click()
  const line = page.getByRole('dialog', { name: CHUCK })
  await expect(line.getByLabel('State')).toHaveValue('delivered')
  await line.getByLabel('State').selectOption({ label: 'Ready' })
  await expect.poll(async () => (await linesOf(order.id))[0].state).toBe('ready')
  await expect(line).toBeVisible()
  await expect(line.getByLabel('State')).toHaveValue('ready')
  await expect(line.getByLabel('State')).toBeEnabled()

  // Closed without a question (nothing of the form changed): the card says Ready, the build task stays
  // finished, as from the Schedule, and the other line is as it was
  await line.getByRole('button', { name: 'Cancel' }).click()
  await expect(line).toBeHidden()
  await expect(chuckRow.getByText('Ready', { exact: true })).toBeVisible()
  expect(await linesOf(order.id)).toMatchObject([
    { state: 'ready', task: chuckTask, title: CHUCK_TASK, done: true },
    { state: 'to_build', title: CHAIRS_TASK, done: false },
  ])
  expect(await tasksIn(order.projectId)).toHaveLength(2)
  expect(errors).toEqual([])
})

// The order's lock, shown holding. Two writes fired at once do not force one to land between the other's
// statements, so those tests pass with or without the lock. These hold the order's row on a session of the
// test's own and fire one write: it must be seen waiting on a lock, must not have landed while the row is held,
// and must land once it is let go. Take the lock out of the write and it never waits: the test fails.
// They are given longer than the 20 seconds the wait for a waiting write may take, so that wait is what reports.
const HELD_TEST_MS = 90_000

test("an order-side write waits for the order's lock: the row held, setItemState does not land until it is let go", async ({ page, context, baseURL }) => {
  test.setTimeout(HELD_TEST_MS)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { order, chuck, chuckTask } = await paidOrder('Schedule held, order side')
  const answer = await whileOrderLocked(
    order.id,
    () => orderAct(page, baseURL, 'setItemState', { id: chuck, state: 'ready' }),
    async (settled) => {
      expect(settled()).toBe(false)
      expect((await linesOf(order.id))[0]).toMatchObject({ state: 'to_build', task: chuckTask, done: false })
    },
  )
  expect(answer).toContain('"ok":true')
  expect((await linesOf(order.id))[0]).toMatchObject({ state: 'ready', task: chuckTask, done: true })
  expectSettled(await storedOrder(order.id))
})

test("a task-side write waits for the order's lock: the row held, completeTask on a build task does not land until it is let go", async ({ page, context, baseURL }) => {
  test.setTimeout(HELD_TEST_MS)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { order, chuckTask } = await paidOrder('Schedule held, task side')
  const answer = await whileOrderLocked(
    order.id,
    () => taskAct(page, baseURL, 'completeTask', { id: chuckTask }),
    async (settled) => {
      expect(settled()).toBe(false)
      expect((await linesOf(order.id))[0]).toMatchObject({ state: 'to_build', task: chuckTask, done: false })
    },
  )
  expect(answer).toContain('"ok":true')
  expect((await linesOf(order.id))[0]).toMatchObject({ state: 'ready', task: chuckTask, done: true })
  expectSettled(await storedOrder(order.id))
})

test("a task no line points at takes no order's lock: with an order's row held, it is ticked at once", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { order } = await paidOrder('Schedule held, plain task')
  // a plain to-do in the same order's project: no line points at it
  const plain = crypto.randomUUID()
  await database()`insert into tasks (id, title, project_id) values (${plain}, ${`${PREFIX}send the invoice`}, ${order.projectId})`
  const { letGo } = await holdOrder(order.id)
  try {
    expect(await taskAct(page, baseURL, 'completeTask', { id: plain })).toContain('"ok":true')
    expect((await database()`select completed_at is not null as done from tasks where id = ${plain}`)[0].done).toBe(true)
  } finally {
    await letGo()
  }
})
