import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { addDays, formatDay, todayInStudio, type Day } from '@/kit/days'
import { buildTaskTitle, planBuildTasks, type BuildItem } from '@/orders/buildTasks'
import { ITEM_STATES, orderLabel } from '@/orders/order'
import { paidLine, stateAfterStock } from '@/orders/rules'
import { addLine, cancelOrderRow, lockOrder, orderWrite, payOrder, reconcileBuildTasks, saveLine, unpayOrder } from '@/orders/statements'
import { deleteEventsTitled, deleteOrdersNamed, deleteTasksTitled, e2eDatabase as database } from './database'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Every order this spec makes has a customer named "E2E orders: …", and every task and event a title starting
// the same. All are deleted after each test, pass or fail: the orders with their lines, their projects and those
// projects' tasks (deleteOrdersNamed), then any task or event left by title (an event outlives its project).
const PREFIX = 'E2E orders: '
async function cleanUp() {
  await deleteOrdersNamed(PREFIX)
  await deleteTasksTitled(PREFIX)
  await deleteEventsTitled(PREFIX)
}

// The two settings the paid tests set (the lead time, and who build tasks go to) are put back after each test
// as they were found before the spec ran: the row removed if there was none, its value restored if there was.
const SETTINGS = ['lead_time_days', 'build_owner_id'] as const
const settingsBefore: Record<string, string | null> = {}
async function readSetting(key: (typeof SETTINGS)[number]): Promise<string | null> {
  const [row] = await database()`select value from settings where key = ${key}`
  return row ? String(row.value) : null
}
async function putSetting(key: (typeof SETTINGS)[number], value: string | null): Promise<void> {
  if (value === null) await database()`delete from settings where key = ${key}`
  else await database()`insert into settings (key, value) values (${key}, ${value}) on conflict (key) do update set value = excluded.value, updated_at = now()`
}

test.beforeAll(async () => {
  await cleanUp()
  for (const key of SETTINGS) settingsBefore[key] = await readSetting(key)
})
test.afterEach(async () => {
  await cleanUp()
  for (const key of SETTINGS) await putSetting(key, settingsBefore[key])
})

/**
 * The page's errors, collected while it runs, so a test can say there were none. A resource from another site
 * that fails to load is not the page's: Home draws the real quick links' site icons, and one can answer 404.
 */
function errorsOf(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const from = message.location().url
    if (from && new URL(from).origin !== new URL(page.url()).origin) return
    errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

/** The card on the page with this title. */
const card = (page: Page, title: string) => page.locator('section', { has: page.getByRole('heading', { level: 3, name: title, exact: true }) })

/**
 * Calls a server action the way the page's own code does (a POST to a page with the action's id in
 * `Next-Action`), as whoever the context's cookie names, and hands back the answer's text. The id is read from
 * the build the run is serving (scripts/e2e-server.ts builds into .next-e2e), by its file (as the manifest names it,
 * relative to src/) and its export name.
 */
async function callAction(page: Page, baseURL: string | undefined, at: string, file: string, name: string, input: unknown): Promise<string> {
  const manifest = JSON.parse(readFileSync('.next-e2e/server/server-reference-manifest.json', 'utf8')) as {
    node: Record<string, { filename?: string; exportedName?: string }>
  }
  const id = Object.entries(manifest.node).find(([, action]) => action.filename === file && action.exportedName === name)?.[0]
  if (!id) throw new Error(`No server action ${name} in ${file} in the build`)
  const response = await page.request.post(at, {
    headers: { 'Next-Action': id, 'Content-Type': 'text/plain;charset=UTF-8', Accept: 'text/x-component', Origin: baseURL ?? '' },
    data: JSON.stringify([input]),
    maxRedirects: 0,
  })
  return response.text()
}

/**
 * An order made straight in the tests' database: its project, then the order, then the project named with
 * `orderLabel` from the number the database gave it (the app does that last step in SQL, in one transaction).
 */
async function makeOrder(customerName: string): Promise<{ id: string; projectId: string; number: number }> {
  const sql = database()
  const id = crypto.randomUUID()
  const projectId = crypto.randomUUID()
  await sql.transaction([
    sql`insert into projects (id, name) values (${projectId}, '')`,
    sql`insert into orders (id, source, customer_name, placed_day, project_id) values (${id}, 'manual', ${customerName}, ${todayInStudio()}, ${projectId})`,
  ])
  const number = Number((await sql`select number from orders where id = ${id}`)[0].number)
  await sql`update projects set name = ${orderLabel(number, customerName)} where id = ${projectId}`
  return { id, projectId, number }
}

/** Two lines on an order, straight in the tests' database: one Chuck, four Mateo chairs. Their ids, in that order. */
async function addTwoLines(orderId: string): Promise<[string, string]> {
  const [first, second] = [crypto.randomUUID(), crypto.randomUUID()]
  await database()`insert into order_items (id, order_id, position, title, quantity, unit_cents) values
    (${first}, ${orderId}, 0, ${`${PREFIX}Chuck`}, 1, 45000), (${second}, ${orderId}, 1, ${`${PREFIX}Mateo chair`}, 4, 20000)`
  return [first, second]
}
const CHUCK_TASK = `Build ${PREFIX}Chuck`
const CHAIRS_TASK = `Build 4 × ${PREFIX}Mateo chair`

/** Each line of the order in its order, with its build task if it has one. */
const linesOf = (orderId: string) => database()`
  select i.state, i.from_stock, t.id as task, t.title, t.due_day::text as due, t.owner_id as owner, t.project_id as project, t.completed_at is not null as done
  from order_items i left join tasks t on t.id = i.task_id where i.order_id = ${orderId} order by i.position`
/** Every task in the order's project, by title. */
const tasksIn = (projectId: string) => database()`select title, due_day::text as due, completed_at is not null as done from tasks where project_id = ${projectId} order by title`
const paidOf = async (orderId: string) => (await database()`select paid_day::text as paid, paid_via as via, due_day::text as due, cancelled_at is not null as cancelled from orders where id = ${orderId}`)[0]

test('an order: made, two lines, shipping, the total on the page and the list, the customer renamed, then deleted with its project', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const name = `${PREFIX}Sarah`
  const renamed = `${PREFIX}Sarah K.`
  const taskTitle = `${PREFIX}send the invoice`

  // New order: the customer's name, and on to its page
  await page.goto('/orders')
  await expect(page.getByRole('heading', { level: 1, name: 'Orders' })).toBeVisible()
  await page.getByRole('button', { name: 'New order' }).click()
  const create = page.getByRole('dialog', { name: 'New order' })
  await create.getByLabel('Customer').fill(name)
  await create.getByRole('button', { name: 'Create' }).click()
  await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/)
  const orderId = page.url().split('/').pop()!
  const [stored] = await database()`select number, project_id from orders where id = ${orderId}`
  const number = Number(stored.number)
  const projectId = String(stored.project_id)
  await expect(page.getByRole('heading', { level: 1, name: orderLabel(number, name) })).toBeVisible()
  await expect(page.getByText('Unpaid', { exact: true })).toBeVisible()
  expect((await database()`select name from projects where id = ${projectId}`)[0].name).toBe(orderLabel(number, name))

  // Two lines: Chuck at $450, then two of them; Green at $60.50
  const items = card(page, 'Items')
  await items.getByLabel('Item').fill('Chuck')
  await items.getByLabel('Price').fill('450')
  await items.getByLabel('Price').press('Enter')
  await expect(items.getByLabel('Item')).toHaveValue('')
  await items.getByRole('button', { name: /^Chuck/ }).click()
  const line = page.getByRole('dialog', { name: 'Chuck' })
  await line.getByLabel('Quantity').fill('2')
  await line.getByRole('button', { name: 'Save' }).click()
  await expect(line).toBeHidden()
  await items.getByLabel('Item').fill('Green')
  await items.getByLabel('Price').fill('60.50')
  await items.getByLabel('Price').press('Enter')
  await expect(items.getByRole('button', { name: /^Green/ })).toBeVisible()

  // Shipping $80: the total is $1,040.50
  await card(page, 'Money').getByRole('button', { name: 'Edit' }).click()
  const money = page.getByRole('dialog', { name: 'Shipping and tax' })
  await money.getByLabel('Shipping').fill('80')
  await money.getByRole('button', { name: 'Save' }).click()
  await expect(money).toBeHidden()
  await expect(card(page, 'Money').getByText('$1,040.50')).toBeVisible()

  // A to-do on the order's own line
  const quick = page.getByLabel('New task')
  await quick.fill(taskTitle)
  await quick.press('Enter')
  await expect(page.getByRole('button', { name: taskTitle, exact: true })).toBeVisible()

  // The list: under Unpaid, with its lines and total
  await page.goto('/orders')
  const unpaid = page.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: 'Unpaid' }) })
  const row = unpaid.getByRole('row').filter({ hasText: name })
  await expect(row).toContainText('$1,040.50')
  await expect(row).toContainText('Chuck, Green')
  await row.getByRole('link', { name: `Order ${number}` }).click()
  await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`))

  // The customer renamed: the title, the project's name and the to-do's label follow
  await card(page, 'Customer').getByRole('button', { name: 'Edit' }).click()
  const customer = page.getByRole('dialog', { name: 'Customer' })
  await customer.getByLabel('Name').fill(renamed)
  await customer.getByRole('button', { name: 'Save' }).click()
  await expect(customer).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: orderLabel(number, renamed) })).toBeVisible()
  expect((await database()`select name from projects where id = ${projectId}`)[0].name).toBe(orderLabel(number, renamed))
  await page.goto('/?who=everyone')
  const label = page.getByRole('link', { name: orderLabel(number, renamed), exact: true })
  await expect(label).toHaveAttribute('href', `/orders/${orderId}`)

  // Deleted: the order, its lines, its project and the project's task are gone
  await label.click()
  await expect(page.getByRole('heading', { level: 1, name: orderLabel(number, renamed) })).toBeVisible()
  await page.getByRole('button', { name: 'Order actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete order' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete this order?' })
  await confirm.getByRole('button', { name: 'Delete' }).click()
  await confirm.getByRole('button', { name: 'Delete for good?' }).click()
  await expect(page).toHaveURL(`${baseURL}/orders`)
  expect(await database()`select id from orders where id = ${orderId}`).toEqual([])
  expect(await database()`select id from order_items where order_id = ${orderId}`).toEqual([])
  expect(await database()`select id from projects where id = ${projectId}`).toEqual([])
  expect(await database()`select id from tasks where title = ${taskTitle}`).toEqual([])
  expect(errors).toEqual([])
})

test('a creator sees nothing of an order but a to-do and its label as plain text, and every write into it is refused', async ({ page, context, baseURL }) => {
  const name = `${PREFIX}Creator check`
  const order = await makeOrder(name)
  const label = orderLabel(order.number, name)
  const today = todayInStudio()
  const buildTitle = `${PREFIX}build the chair`
  const plainTitle = `${PREFIX}a task with no project`
  const eventTitle = `${PREFIX}fitting`
  // What was typed in the order's project: never sent to a creator, in any form
  const taskNotes = 'Private task note 7f3a: ship to the back door'
  const eventNotes = 'Private event note 7f3a: bring the swatches'
  const eventPlace = 'Private place 7f3a'
  const buildId = crypto.randomUUID()
  const eventId = crypto.randomUUID()
  await database()`insert into tasks (id, title, notes, project_id) values (${buildId}, ${buildTitle}, ${taskNotes}, ${order.projectId}), (${crypto.randomUUID()}, ${plainTitle}, '', null)`
  await database()`insert into events (id, title, start_day, end_day, location, notes, project_id) values (${eventId}, ${eventTitle}, ${today}, ${today}, ${eventPlace}, ${eventNotes}, ${order.projectId})`
  const secrets = [taskNotes, eventNotes, eventPlace]
  await context.addCookies([await sessionCookie(creator, baseURL)])

  // The order and its project are not there for them
  await page.goto('/orders')
  await expect(page).toHaveURL(`${baseURL}/`)
  await page.goto(`/orders/${order.id}`)
  await expect(page).toHaveURL(`${baseURL}/`)
  await page.goto(`/projects/${order.projectId}`)
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  await page.goto('/projects')
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible()
  await expect(page.getByText(label)).toHaveCount(0)

  // Everyone's to-do: the task's title and the order's label, as plain text; the row opens nothing. What was
  // typed in the project is nowhere in what the pages send, the page's own data included
  for (const address of ['/?who=everyone', '/tasks?who=everyone', `/calendar?view=week&day=${today}`, `/calendar?view=week&day=${today}&event=${eventId}`]) {
    const sent = await (await page.request.get(address)).text()
    expect(sent).toContain(buildTitle)
    for (const secret of secrets) expect(sent).not.toContain(secret)
  }
  await page.goto('/?who=everyone')
  const row = page.getByRole('row').filter({ hasText: buildTitle })
  await expect(row).toContainText(label)
  await expect(row.getByRole('link')).toHaveCount(0)
  await expect(row.getByRole('button', { name: new RegExp(buildTitle) })).toHaveCount(0)
  await row.getByText(buildTitle).click()
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // The calendar shows the event's title, and opens neither it nor the order's task
  await page.goto(`/calendar?view=week&day=${today}&event=${eventId}`)
  await expect(page.getByText(eventTitle)).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('button', { name: eventTitle })).toHaveCount(0)

  // No project picker offers the order's project
  await page.goto('/?who=everyone')
  await page.getByRole('button', { name: plainTitle, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Task' })
  await expect(dialog.getByLabel('Project')).toBeVisible()
  expect(await dialog.getByLabel('Project').locator('option').allTextContents()).not.toContain(label)
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // Called straight, as the page's own code would: each is refused and nothing changes
  const at = `/orders/${order.id}`
  expect(await callAction(page, baseURL, at, 'orders/actions.ts', 'saveOrderDetails', { id: order.id, customerName: `${PREFIX}taken`, customerEmail: '', delivery: 'pickup', address: 'x', channel: '' })).toContain('You cannot do that.')
  expect(await callAction(page, baseURL, at, 'orders/actions.ts', 'deleteOrder', { id: order.id })).toContain('You cannot do that.')
  expect(await callAction(page, baseURL, at, 'projects/actions.ts', 'saveProjectNotes', { id: order.projectId, notes: 'Read by a creator' })).toContain('Not allowed.')
  expect(await callAction(page, baseURL, '/', 'tasks/actions.ts', 'addTask', { title: `${PREFIX}slipped in`, projectId: order.projectId })).toContain('Not allowed.')
  const change = { id: buildId, title: `${PREFIX}renamed`, ownerId: null, dueDay: null, notes: '', projectId: order.projectId, repeat: null }
  expect(await callAction(page, baseURL, '/', 'tasks/actions.ts', 'updateTask', change)).toContain('Not allowed.')
  expect(await callAction(page, baseURL, '/', 'tasks/actions.ts', 'updateTask', { ...change, projectId: null })).toContain('Not allowed.')
  expect(await callAction(page, baseURL, '/', 'tasks/actions.ts', 'deleteTask', { id: buildId })).toContain('Not allowed.')
  const newEvent = {
    title: `${PREFIX}slipped in`, startDay: today, endDay: today, allDay: true, startTime: null, endTime: null,
    location: '', notes: '', repeat: null, repeatUntil: null, projectId: order.projectId,
  }
  expect(await callAction(page, baseURL, '/calendar', 'calendar/actions.ts', 'saveEvent', newEvent)).toContain('Not allowed.')
  expect(await callAction(page, baseURL, '/calendar', 'calendar/actions.ts', 'saveEvent', { ...newEvent, id: eventId, title: eventTitle, projectId: null })).toContain('Not allowed.')
  expect(await callAction(page, baseURL, '/calendar', 'calendar/actions.ts', 'deleteEvent', { id: eventId })).toContain('Not allowed.')
  const [after] = await database()`select o.customer_name, o.delivery, o.address, p.name, p.notes from orders o join projects p on p.id = o.project_id where o.id = ${order.id}`
  expect(after).toEqual({ customer_name: name, delivery: 'shipping', address: '', name: label, notes: '' })
  expect(await database()`select title, notes from tasks where project_id = ${order.projectId}`).toEqual([{ title: buildTitle, notes: taskNotes }])
  expect(await database()`select title, notes, location from events where project_id = ${order.projectId}`).toEqual([{ title: eventTitle, notes: eventNotes, location: eventPlace }])
  expect(await database()`select id from events where title = ${newEvent.title}`).toEqual([])

  // The tick is theirs: checking the order's task off works
  await page.goto('/?who=everyone')
  await page.getByRole('checkbox', { name: buildTitle }).click()
  await expect.poll(async () => (await database()`select completed_at is not null as done from tasks where id = ${buildId}`)[0].done).toBe(true)
  await database()`update tasks set completed_at = null where id = ${buildId}`

  // Nor can an admin rename or delete it from the project side
  await context.clearCookies()
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const projectPage = `/projects/${order.projectId}`
  expect(await callAction(page, baseURL, projectPage, 'projects/actions.ts', 'renameProject', { id: order.projectId, name: `${PREFIX}renamed` })).toContain('This belongs to an order.')
  expect(await callAction(page, baseURL, projectPage, 'projects/actions.ts', 'deleteProject', { id: order.projectId })).toContain('This belongs to an order.')
  expect((await database()`select name from projects where id = ${order.projectId}`)[0]?.name).toBe(label)

  // An admin opening the project's address lands on the order
  await page.goto(projectPage)
  await expect(page).toHaveURL(`${baseURL}/orders/${order.id}`)
  await expect(page.getByRole('heading', { level: 1, name: label })).toBeVisible()

  // For an admin the same row opens, with its notes
  await page.goto('/?who=everyone')
  await page.getByRole('button', { name: buildTitle, exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Task' }).getByLabel('Notes')).toHaveValue(taskNotes)
})

test('paid by hand: due a lead time on, a build task for each line, the due day moved, From stock, not paid after all refused, cancelled', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const name = `${PREFIX}Paid by hand`
  const order = await makeOrder(name)
  const label = orderLabel(order.number, name)
  await addTwoLines(order.id)
  const today = todayInStudio()
  const paidDay = addDays(today, -5)
  const dueDay = addDays(paidDay, 30)
  await putSetting('lead_time_days', '30')

  // Settings: build tasks go to the E2E creator
  await page.goto('/settings')
  await page.getByLabel('Build tasks go to').selectOption({ label: creator.name })
  await expect(page.getByText(`Build tasks go to ${creator.name}.`)).toBeVisible()
  expect(await readSetting('build_owner_id')).toBe(creator.id)

  // Mark paid, five days ago, by transfer: due 30 days after that day
  await page.goto(`/orders/${order.id}`)
  const money = card(page, 'Money')
  await money.getByRole('button', { name: 'Mark paid' }).click()
  const paying = page.getByRole('dialog', { name: 'Mark paid' })
  await expect(paying.getByLabel('Paid on')).toHaveValue(today)
  await paying.getByLabel('Paid on').fill(paidDay)
  await paying.getByLabel('How').selectOption({ label: 'Transfer' })
  await paying.getByRole('button', { name: 'Mark paid' }).click()
  await expect(paying).toBeHidden()
  await expect(money.getByText(paidLine(paidDay, 'transfer', today))).toBeVisible()
  await expect(money.getByText(formatDay(dueDay, today), { exact: true })).toBeVisible()
  await expect(money.getByRole('button', { name: 'Mark paid' })).toHaveCount(0)
  await expect(page.getByText('To make', { exact: true })).toBeVisible()
  expect(await paidOf(order.id)).toEqual({ paid: paidDay, via: 'transfer', due: dueDay, cancelled: false })

  // A build task for each line: titled for it, due on the order's day, the build owner's, in the order's project
  const todo = card(page, 'To-do')
  await expect(todo.getByRole('button', { name: CHUCK_TASK, exact: true })).toBeVisible()
  await expect(todo.getByRole('button', { name: CHAIRS_TASK, exact: true })).toBeVisible()
  const made = await linesOf(order.id)
  expect(made).toMatchObject([
    { state: 'to_build', from_stock: false, title: CHUCK_TASK, due: dueDay, owner: creator.id, project: order.projectId, done: false },
    { state: 'to_build', from_stock: false, title: CHAIRS_TASK, due: dueDay, owner: creator.id, project: order.projectId, done: false },
  ])
  expect(await tasksIn(order.projectId)).toHaveLength(2)

  // Everyone's to-do shows both, under the order's label
  await page.goto('/?who=everyone')
  for (const title of [CHUCK_TASK, CHAIRS_TASK]) {
    const row = page.getByRole('row').filter({ hasText: title })
    await expect(row.getByRole('link', { name: label, exact: true })).toHaveAttribute('href', `/orders/${order.id}`)
    await expect(row).toContainText(formatDay(dueDay, today))
  }

  // A build task's dialog says whose it is, and has no Delete, Project or Repeat; the action refuses too
  await page.goto(`/orders/${order.id}`)
  await todo.getByRole('button', { name: CHUCK_TASK, exact: true }).click()
  const task = page.getByRole('dialog', { name: 'Task' })
  await expect(task.getByText(`Build task for ${label}`)).toBeVisible()
  await expect(task.getByLabel('Title')).toHaveValue(CHUCK_TASK)
  await expect(task.getByRole('button', { name: 'Delete' })).toHaveCount(0)
  await expect(task.getByLabel('Project')).toHaveCount(0)
  await expect(task.getByLabel('Repeat')).toHaveCount(0)
  await task.getByRole('button', { name: 'Cancel' }).click()
  await expect(task).toBeHidden()
  const at = `/orders/${order.id}`
  const chuckTask = String(made[0].task)
  expect(await callAction(page, baseURL, at, 'tasks/actions.ts', 'deleteTask', { id: chuckTask })).toContain("This is an order's build task. Mark the item From stock on the order.")
  const moved = { id: chuckTask, title: CHUCK_TASK, ownerId: creator.id, dueDay, notes: '', projectId: null, repeat: 'weekly' }
  expect(await callAction(page, baseURL, at, 'tasks/actions.ts', 'updateTask', moved)).toContain('"ok":true')
  expect(await database()`select project_id, repeat from tasks where id = ${chuckTask}`).toEqual([{ project_id: order.projectId, repeat: null }])

  // The due day changed in place: both open tasks move with it
  const later = addDays(dueDay, 10)
  await page.goto(`/orders/${order.id}`)
  await money.getByRole('button', { name: 'Change due day' }).click()
  await money.getByLabel('Due day').fill(later)
  await money.getByRole('button', { name: 'Save' }).click()
  await expect(money.getByText(formatDay(later, today), { exact: true })).toBeVisible()
  expect((await linesOf(order.id)).map((line) => line.due)).toEqual([later, later])

  // One finished; the due day changed again moves only the open one
  await page.getByRole('checkbox', { name: CHUCK_TASK }).click()
  await expect.poll(async () => (await linesOf(order.id))[0].done).toBe(true)
  const latest = addDays(dueDay, 20)
  await money.getByRole('button', { name: 'Change due day' }).click()
  await money.getByLabel('Due day').fill(latest)
  await money.getByRole('button', { name: 'Save' }).click()
  await expect(money.getByText(formatDay(latest, today), { exact: true })).toBeVisible()
  expect((await linesOf(order.id)).map((line) => [line.title, line.due, line.done])).toEqual([[CHUCK_TASK, later, true], [CHAIRS_TASK, latest, false]])

  // Not paid after all is refused once a task is finished
  await page.getByRole('button', { name: 'Order actions' }).click()
  await page.getByRole('menuitem', { name: 'Not paid after all' }).click()
  await expect(page.getByText('Work has started. Cancel the order instead.')).toBeVisible()
  expect(await paidOf(order.id)).toEqual({ paid: paidDay, via: 'transfer', due: latest, cancelled: false })

  // The chairs come from stock after all: the line is ready and its open build task is gone
  const items = card(page, 'Items')
  await items.getByRole('button', { name: new RegExp(`^${PREFIX}Mateo chair`) }).click()
  const line = page.getByRole('dialog', { name: `${PREFIX}Mateo chair` })
  await line.getByRole('switch', { name: 'From stock' }).click()
  await line.getByRole('button', { name: 'Save' }).click()
  await expect(line).toBeHidden()
  await expect(todo.getByRole('button', { name: CHAIRS_TASK, exact: true })).toHaveCount(0)
  expect((await linesOf(order.id))[1]).toMatchObject({ state: 'ready', from_stock: true, task: null })
  expect(await tasksIn(order.projectId)).toEqual([{ title: CHUCK_TASK, due: later, done: true }])

  // Not from stock after all: to build again, with a new build task due on the order's day
  await items.getByRole('button', { name: new RegExp(`^${PREFIX}Mateo chair`) }).click()
  await line.getByRole('switch', { name: 'From stock' }).click()
  await line.getByRole('button', { name: 'Save' }).click()
  await expect(line).toBeHidden()
  await expect(todo.getByRole('button', { name: CHAIRS_TASK, exact: true })).toBeVisible()
  expect((await linesOf(order.id))[1]).toMatchObject({ state: 'to_build', from_stock: false, title: CHAIRS_TASK, due: latest, owner: creator.id, done: false })

  // Cancelled, for good: said before the second press. The open task goes, the finished one stays
  await page.getByRole('button', { name: 'Order actions' }).click()
  await page.getByRole('menuitem', { name: 'Cancel order' }).click()
  const cancel = page.getByRole('dialog', { name: 'Cancel this order?' })
  await expect(cancel.getByText('This is final.', { exact: false })).toBeVisible()
  await cancel.getByRole('button', { name: 'Cancel order' }).click()
  await cancel.getByRole('button', { name: 'Cancel for good?' }).click()
  await expect(cancel).toBeHidden()
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible()
  expect(await paidOf(order.id)).toEqual({ paid: paidDay, via: 'transfer', due: latest, cancelled: true })
  expect(await tasksIn(order.projectId)).toEqual([{ title: CHUCK_TASK, due: later, done: true }])
  expect((await linesOf(order.id)).map((row) => row.task)).toEqual([chuckTask, null])
  await expect(money.getByRole('button', { name: 'Change due day' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Order actions' })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('marked paid twice at once, an order gets one build task for each line; lines added and removed keep theirs; not paid after all takes them away', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const order = await makeOrder(`${PREFIX}Paid twice`)
  const [, chairs] = await addTwoLines(order.id)
  const today = todayInStudio()
  const dueDay = addDays(today, 30)
  await putSetting('lead_time_days', '30')
  await putSetting('build_owner_id', null)
  const at = `/orders/${order.id}`
  const act = (name: string, input: unknown) => callAction(page, baseURL, at, 'orders/actions.ts', name, input)

  // A day after today is refused, and nothing is paid
  expect(await act('markOrderPaid', { id: order.id, paidDay: addDays(today, 1), paidVia: 'cash' })).toContain('Pick today or a day before it.')
  expect((await paidOf(order.id)).paid).toBeNull()

  // Two calls at once, as a double press or two tabs would send: one pays, the other is told it is paid already
  const pay = () => act('markOrderPaid', { id: order.id, paidDay: today, paidVia: 'cash' })
  const answers = await Promise.all([pay(), pay()])
  expect(answers.filter((answer) => answer.includes('"ok":true'))).toHaveLength(1)
  expect(answers.filter((answer) => answer.includes('This order is already paid.'))).toHaveLength(1)
  expect(await paidOf(order.id)).toEqual({ paid: today, via: 'cash', due: dueDay, cancelled: false })
  // Two build tasks, not four: one for each line, and no other task in the order's project. Nobody is picked, so nobody owns them
  expect((await linesOf(order.id)).map((line) => [line.title, line.due, line.owner])).toEqual([[CHUCK_TASK, dueDay, null], [CHAIRS_TASK, dueDay, null]])
  expect(await tasksIn(order.projectId)).toHaveLength(2)

  // The due day is never before the day it was paid
  expect(await act('setOrderDueDay', { id: order.id, dueDay: addDays(today, -1) })).toContain('The due day cannot be before the day it was paid.')
  expect((await paidOf(order.id)).due).toBe(dueDay)

  // A line added to the paid order gets its build task with it
  const added = await act('addOrderItem', { orderId: order.id, title: `${PREFIX}Green`, unitCents: 6_050 })
  expect(added).toContain('"ok":true')
  expect((await linesOf(order.id)).map((line) => [line.title, line.due])).toEqual([[CHUCK_TASK, dueDay], [CHAIRS_TASK, dueDay], [`Build ${PREFIX}Green`, dueDay]])

  // Its quantity changed: the open build task is retitled
  const [green] = await database()`select id from order_items where order_id = ${order.id} and title = ${`${PREFIX}Green`}`
  expect(await act('updateOrderItem', { id: green.id, title: `${PREFIX}Green`, collection: '', quantity: 3, unitCents: 6_050, fromStock: false })).toContain('"ok":true')
  expect((await linesOf(order.id))[2].title).toBe(`Build 3 × ${PREFIX}Green`)

  // A line removed takes its open build task with it; the last line of a paid order stays
  expect(await act('removeOrderItem', { id: green.id })).toContain('"ok":true')
  expect(await act('removeOrderItem', { id: chairs })).toContain('"ok":true')
  expect(await tasksIn(order.projectId)).toEqual([{ title: CHUCK_TASK, due: dueDay, done: false }])
  const [last] = await database()`select id from order_items where order_id = ${order.id}`
  expect(await act('removeOrderItem', { id: last.id })).toContain('A paid order keeps at least one item.')
  expect(await linesOf(order.id)).toHaveLength(1)

  // Not paid after all, while nothing has started: the paid day, how and the due day clear, and the build task goes
  expect(await act('markOrderUnpaid', { id: order.id })).toContain('"ok":true')
  expect(await paidOf(order.id)).toEqual({ paid: null, via: null, due: null, cancelled: false })
  expect(await tasksIn(order.projectId)).toEqual([])
  expect((await linesOf(order.id)).map((line) => line.task)).toEqual([null])
  expect(await act('setOrderDueDay', { id: order.id, dueDay })).toContain('This order is not paid yet.')
})

// The transactions themselves, straight at the tests' database. An order write is one batch (orderWrite): the
// order's row locked, the action's guarded statement, the build tasks reconciled from the rows as they are.
// Nothing in a batch comes from a read taken before it, so sending two of them in either order, or at once, is
// everything two racing actions can do.

const dialect = new PgDialect()
/** One transaction of these statements, as the actions' batch sends them. Each statement's rows. */
function send(statements: SQL[]) {
  const sql = database()
  return sql.transaction(
    statements.map((statement) => {
      const query = dialect.sqlToQuery(statement)
      return sql.query(query.sql, query.params)
    }),
  )
}

type StoredLine = BuildItem & { taskTitle: string | null; taskDue: Day | null; taskOwner: string | null }
type StoredOrder = { paid: boolean; cancelled: boolean; dueDay: Day | null; items: StoredLine[]; tasks: number }
/** The order as planBuildTasks reads it, each line with its task as stored, and how many tasks its project holds. */
async function storedOrder(orderId: string): Promise<StoredOrder> {
  const sql = database()
  const [order] = await sql`
    select o.paid_day is not null as paid, o.cancelled_at is not null as cancelled, o.due_day::text as due,
      (select count(*)::int from tasks t where t.project_id = o.project_id) as tasks
    from orders o where o.id = ${orderId}`
  const lines = await sql`
    select i.id, i.title, i.quantity, i.from_stock, i.state, i.task_id, t.completed_at is null as open,
      t.title as task_title, t.due_day::text as task_due, t.owner_id as task_owner
    from order_items i left join tasks t on t.id = i.task_id where i.order_id = ${orderId} order by i.position, i.id`
  return {
    paid: order.paid,
    cancelled: order.cancelled,
    dueDay: order.due,
    tasks: order.tasks,
    items: lines.map((line) => ({
      id: line.id,
      title: line.title,
      quantity: line.quantity,
      fromStock: line.from_stock,
      state: line.state,
      taskId: line.task_id,
      taskOpen: line.task_id === null ? null : line.open,
      taskTitle: line.task_title,
      taskDue: line.task_due,
      taskOwner: line.task_owner,
    })),
  }
}
/**
 * The order's build tasks are what the rule says: planBuildTasks has nothing to make or remove, every open build
 * task is titled for its line as stored and due on the order's day, and the project holds no task a line does
 * not point at.
 */
function expectSettled(order: StoredOrder) {
  expect(planBuildTasks(order)).toEqual({ create: [], remove: [] })
  for (const item of order.items) if (item.taskOpen) expect([item.taskTitle, item.taskDue]).toEqual([buildTaskTitle(item), order.dueDay])
  expect(order.tasks).toBe(order.items.filter((item) => item.taskId !== null).length)
}

test('the paying transaction, sent twice at once, pays once and makes each task once', async () => {
  const order = await makeOrder(`${PREFIX}Paid at once`)
  await addTwoLines(order.id)
  const today = todayInStudio()
  const dueDay = addDays(today, 30)
  const pay = () => send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay }), null))
  const answers = await Promise.all([pay(), pay()])
  // each batch: the lock, the pay, the removal, the tasks made
  expect(answers.map(([, [paid], , [made]]) => [paid.paid, made.made]).sort()).toEqual([[0, 0], [1, 2]])
  expect(await tasksIn(order.projectId)).toEqual([{ title: CHAIRS_TASK, due: dueDay, done: false }, { title: CHUCK_TASK, due: dueDay, done: false }])
  expect((await linesOf(order.id)).map((line) => line.title)).toEqual([CHUCK_TASK, CHAIRS_TASK])
  expectSettled(await storedOrder(order.id))
})

// A line of every shape: from stock or not, in each state, with no task, an open one, a finished one
const SHAPES = [false, true].flatMap((fromStock) => ITEM_STATES.flatMap((state) => (['none', 'open', 'done'] as const).map((task) => ({ fromStock, state, task }))))
/** Puts `sets` lines of every shape on the order, in SHAPES' order, one of it or four by turns, each task in the order's project. */
async function addShapedLines(order: { id: string; projectId: string }, sets = 1) {
  const sql = database()
  const lines = Array.from({ length: sets }, () => SHAPES).flat().map((shape, position) => ({
    id: crypto.randomUUID(),
    position,
    title: `${PREFIX}${position} ${shape.state} ${shape.fromStock ? 'stock' : 'made'} ${shape.task}`,
    quantity: position % 2 === 0 ? 1 : 4,
    from_stock: shape.fromStock,
    state: shape.state,
    task_id: shape.task === 'none' ? null : crypto.randomUUID(),
    done: shape.task === 'done',
  }))
  const tasks = lines.filter((line) => line.task_id !== null).map((line) => ({ id: line.task_id, title: `${PREFIX}as it was ${line.position}`, done: line.done }))
  await sql.query(
    `insert into tasks (id, title, project_id, due_day, completed_at)
     select x.id, x.title, $2, '2026-01-01', case when x.done then now() end from jsonb_to_recordset($1::jsonb) as x(id text, title text, done boolean)`,
    [JSON.stringify(tasks), order.projectId],
  )
  await sql.query(
    `insert into order_items (id, order_id, position, title, quantity, unit_cents, from_stock, state, task_id)
     select x.id, $2, x.position, x.title, x.quantity, 100, x.from_stock, x.state, x.task_id
     from jsonb_to_recordset($1::jsonb) as x(id text, position int, title text, quantity int, from_stock boolean, state text, task_id text)`,
    [JSON.stringify(lines), order.id],
  )
}

test('the reconcile writes what planBuildTasks says: every line shape, on an order not paid, paid, and cancelled either way', async () => {
  const sql = database()
  const today = todayInStudio()
  const dueDay = addDays(today, 30)
  const made = { create: 0, remove: 0 }
  for (const [name, paid, cancelled] of [['not paid', false, false], ['paid', true, false], ['paid, cancelled', true, true], ['not paid, cancelled', false, true]] as const) {
    const order = await makeOrder(`${PREFIX}Rule ${name}`)
    if (paid) await sql`update orders set paid_day = ${today}, paid_via = 'cash', due_day = ${dueDay} where id = ${order.id}`
    if (cancelled) await sql`update orders set cancelled_at = now() where id = ${order.id}`
    await addShapedLines(order)

    const before = await storedOrder(order.id)
    expect(before.items).toHaveLength(SHAPES.length)
    const plan = planBuildTasks(before)
    await send([lockOrder(order.id), ...reconcileBuildTasks(order.id, creator.id)])
    const after = await storedOrder(order.id)

    for (const [at, was] of before.items.entries()) {
      const now = after.items[at]
      const planned = plan.create.find((task) => task.itemId === was.id)
      const what = `${name}: ${was.title}`
      if (was.taskId !== null && plan.remove.includes(was.taskId)) {
        expect([what, now.taskId]).toEqual([what, null])
      } else if (planned) {
        expect([what, now.taskOpen, now.taskTitle, now.taskDue, now.taskOwner]).toEqual([what, true, planned.title, planned.dueDay, creator.id])
        expect(now.taskId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
      } else {
        expect([what, now.taskId, now.taskOpen, now.taskTitle, now.taskDue]).toEqual([what, was.taskId, was.taskOpen, was.taskTitle, was.taskDue])
      }
      // nothing but the task changes: the line is as it was
      expect([now.title, now.quantity, now.fromStock, now.state]).toEqual([was.title, was.quantity, was.fromStock, was.state])
    }
    // a removed task is gone from the project, a made one is in it, and no other task came or went
    expect(after.tasks).toBe(before.tasks - plan.remove.length + plan.create.length)
    expect(planBuildTasks(after)).toEqual({ create: [], remove: [] })
    // run again, it changes nothing
    await send([lockOrder(order.id), ...reconcileBuildTasks(order.id, creator.id)])
    expect(await storedOrder(order.id)).toEqual(after)
    made.create += plan.create.length
    made.remove += plan.remove.length
  }
  // the table reached both halves of the rule: on the paid order two lines get a task and four lose one; each other order loses all eight open ones
  expect(made).toEqual({ create: 2, remove: 4 + 8 + 8 + 8 })
})

test('a saved line ends in the state stateAfterStock says: every line shape, From stock turned on and off, on an order paid and not', async () => {
  const today = todayInStudio()
  for (const paid of [true, false]) {
    const order = await makeOrder(`${PREFIX}State ${paid ? 'paid' : 'not paid'}`)
    if (paid) await database()`update orders set paid_day = ${today}, paid_via = 'cash', due_day = ${addDays(today, 30)} where id = ${order.id}`
    // every shape twice: the first set saved with From stock on, the second with it off
    await addShapedLines(order, 2)
    const before = await storedOrder(order.id)
    const target = (at: number) => at < SHAPES.length
    const saves = before.items.map((item, at) => saveLine({ id: item.id, title: item.title, collection: '', quantity: item.quantity, unitCents: 100, fromStock: target(at) }))
    await send([lockOrder(order.id), ...saves, ...reconcileBuildTasks(order.id, null)])
    const after = await storedOrder(order.id)
    expect(after.items.map((item, at) => [before.items[at].title, target(at), item.fromStock, item.state])).toEqual(
      before.items.map((item, at) => [item.title, target(at), target(at), stateAfterStock(item, target(at))]),
    )
    // nothing was renamed, so no task was retitled; and the build tasks follow the new states
    for (const [at, item] of after.items.entries()) if (item.taskId !== null && item.taskId === before.items[at].taskId) expect(item.taskTitle).toBe(before.items[at].taskTitle)
    expect(planBuildTasks(after)).toEqual({ create: [], remove: [] })
  }
})

// Two writes to one order, each a whole transaction, sent in either order and at once. Whichever commits first,
// the build tasks end as the rule says
const GREEN = `${PREFIX}Green`
type Race = {
  name: string
  /** An order made for this run, and the two transactions that race on it. */
  setUp: () => Promise<{ orderId: string; first: SQL[]; second: SQL[] }>
  /** What must be true afterwards, beyond the build tasks being settled. */
  check: (order: StoredOrder) => void
}
const racePay = (orderId: string) => orderWrite(orderId, payOrder({ id: orderId, paidDay: todayInStudio(), paidVia: 'cash', dueDay: addDays(todayInStudio(), 30) }), null)
const raceAdd = (orderId: string) => orderWrite(orderId, addLine({ id: crypto.randomUUID(), orderId, title: GREEN, unitCents: 6_050 }), null)
async function twoLineOrder(name: string, paid: boolean) {
  const order = await makeOrder(`${PREFIX}${name}`)
  const [chuck, chairs] = await addTwoLines(order.id)
  if (paid) {
    await send(racePay(order.id))
    // the race starts from a paid order with a build task on each line
    expect(open(await storedOrder(order.id))).toBe(2)
  }
  return { order, chuck, chairs }
}
function open(order: StoredOrder) {
  return order.items.filter((item) => item.taskOpen === true).length
}

const races: Race[] = [
  {
    name: 'a line added while the order is being paid',
    setUp: async () => {
      const { order } = await twoLineOrder('Race add, pay', false)
      return { orderId: order.id, first: raceAdd(order.id), second: racePay(order.id) }
    },
    check: (order) => expect([order.paid, order.items.length, open(order)]).toEqual([true, 3, 3]),
  },
  {
    name: 'From stock turned off while the order is being paid',
    setUp: async () => {
      const { order, chairs } = await twoLineOrder('Race stock, pay', false)
      await database()`update order_items set from_stock = true, state = 'ready' where id = ${chairs}`
      const save = saveLine({ id: chairs, title: `${PREFIX}Mateo chair`, collection: '', quantity: 4, unitCents: 20_000, fromStock: false })
      return { orderId: order.id, first: orderWrite(order.id, save, null), second: racePay(order.id) }
    },
    check: (order) => expect([order.paid, order.items.map((item) => [item.fromStock, item.state]), open(order)]).toEqual([true, [[false, 'to_build'], [false, 'to_build']], 2]),
  },
  {
    name: 'a line retitled, four of it now two, while the order is being paid',
    setUp: async () => {
      const { order, chairs } = await twoLineOrder('Race retitle, pay', false)
      const save = saveLine({ id: chairs, title: `${PREFIX}Mateo chair, oak`, collection: '', quantity: 2, unitCents: 20_000, fromStock: false })
      return { orderId: order.id, first: orderWrite(order.id, save, null), second: racePay(order.id) }
    },
    check: (order) => expect([order.paid, order.items.map((item) => item.taskTitle)]).toEqual([true, [CHUCK_TASK, `Build 2 × ${PREFIX}Mateo chair, oak`]]),
  },
  {
    name: 'a line added to a paid order while it is being marked not paid',
    setUp: async () => {
      const { order } = await twoLineOrder('Race add, unpay', true)
      return { orderId: order.id, first: raceAdd(order.id), second: orderWrite(order.id, unpayOrder(order.id), null) }
    },
    check: (order) => expect([order.paid, order.items.length, order.tasks]).toEqual([false, 3, 0]),
  },
  {
    name: 'a line added to a paid order while it is being cancelled',
    setUp: async () => {
      const { order } = await twoLineOrder('Race add, cancel', true)
      return { orderId: order.id, first: raceAdd(order.id), second: orderWrite(order.id, cancelOrderRow(order.id), null) }
    },
    check: (order) => expect([order.cancelled, order.items.length, order.tasks]).toEqual([true, 3, 0]),
  },
]
for (const race of races) {
  test(`${race.name}: whichever commits first, the build tasks end as the rule says`, async () => {
    for (const how of ['the first, then the second', 'the second, then the first', 'both at once'] as const) {
      const { orderId, first, second } = await race.setUp()
      if (how === 'the first, then the second') await send(first).then(() => send(second))
      else if (how === 'the second, then the first') await send(second).then(() => send(first))
      else await Promise.all([send(first), send(second)])
      const order = await storedOrder(orderId)
      expectSettled(order)
      race.check(order)
    }
  })
}

test('a finished build task reopened just before its order is cancelled goes with the open ones', async () => {
  const { order, chuck } = await twoLineOrder('Race reopen, cancel', true)
  const sql = database()
  const [{ task }] = await sql`select task_id as task from order_items where id = ${chuck}`
  await sql`update tasks set completed_at = now(), updated_at = now() where id = ${task}`
  // What a cancel that read the task finished used to leave behind: the reopen commits, then the cancel's transaction
  await sql`update tasks set completed_at = null, updated_at = now() where id = ${task}`
  await send(orderWrite(order.id, cancelOrderRow(order.id), null))
  const after = await storedOrder(order.id)
  expectSettled(after)
  expect([after.cancelled, after.tasks]).toEqual([true, 0])
})
