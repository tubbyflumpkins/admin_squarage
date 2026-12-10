import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { todayInStudio } from '@/kit/days'
import { orderLabel } from '@/orders/order'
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

test.beforeAll(cleanUp)
test.afterEach(cleanUp)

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
