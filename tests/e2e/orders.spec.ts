import { expect, test, type Page } from '@playwright/test'
import { sql, type SQL } from 'drizzle-orm'
import { addDays, formatDay, todayInStudio } from '@/kit/days'
import { planBuildTasks } from '@/orders/buildTasks'
import { orderLabel, orderNumber } from '@/orders/order'
import { paidLine, stateAfterStock } from '@/orders/rules'
import { addLine, cancelOrderRow, lockOrder, newOrderRows, orderWrite, payOrder, reconcileBuildTasks, saveLine, unpayOrder } from '@/orders/statements'
import { newOrderPaid } from '@/payments/statements'
import { Client } from '@neondatabase/serverless'
import { LINKS_PREFIX, deleteCollectionsNamed, deleteE2ELinks, deleteProductsNamed, e2eDatabase as database, e2eDatabaseAddress, insertE2ELink } from './database'
import {
  CHAIRS_TASK, CHUCK_TASK, PREFIX, SHAPES, addShapedLines, addTwoLines, callAction, card, errorsOf, expectSettled, linesOf, makeOrder, ownRows,
  paidOf, paymentPill, putSetting, readNumbers, readSetting, send, storedOrder, tasksIn, type StoredOrder,
} from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// The helpers, the "E2E orders: " prefix every row here starts with, and the clean-up after each test are in
// ./orders, shared with schedule.spec.ts.
ownRows()

// The picked-line test makes a product and a collection titled "E2E catalog: …" (handle "e2e-catalog-…"), the
// catalog spec's own prefix, straight in the tests' database. They go after each test, after the orders
// (ownRows' clean-up runs first): products, then collections.
const CATALOG = 'E2E catalog: '

/** The Receipt card's Total, as it reads. */
const totalOf = (page: Page) => card(page, 'Receipt').locator('dt', { hasText: /^Total$/ }).locator('xpath=following-sibling::dd[1]')
/** The top of the page: the order's number, and its marks (Paid, Unpaid, Cancelled…). */
const header = (page: Page) => page.locator('header', { has: page.getByRole('heading', { level: 1 }) })
/** The step the order's page shows it at: the pressed one in the Status card's row. */
const currentStep = (page: Page) => card(page, 'Status').getByRole('list', { name: 'Status of the order' }).locator('button[aria-current="step"]')
async function catalogCleanUp() {
  await deleteProductsNamed(CATALOG)
  await deleteCollectionsNamed(CATALOG, 'e2e-catalog-')
}
test.beforeAll(catalogCleanUp)
test.afterEach(catalogCleanUp)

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
  const heading = page.getByRole('heading', { level: 1, name: `Order ${orderNumber(number)}`, exact: true })
  await expect(heading).toBeVisible()
  await expect(header(page).getByText('Unpaid', { exact: true })).toBeVisible()
  await expect(card(page, 'Customer').getByText(name, { exact: true })).toBeVisible()
  expect((await database()`select name from projects where id = ${projectId}`)[0].name).toBe(orderLabel(number, name))

  // The receipt, one form: two of Chuck at $450, Green at $60.50, shipping $80. The total is said as it is typed
  const receipt = card(page, 'Receipt')
  await expect(receipt.getByText('No items yet. Add them with Edit.')).toBeVisible()
  await receipt.getByRole('button', { name: 'Edit' }).click()
  const form = page.getByRole('dialog', { name: 'Receipt' })
  await form.getByRole('button', { name: 'Add item' }).click()
  const first = form.getByRole('group', { name: 'Item 1' })
  await first.getByLabel('Item').fill('Chuck')
  await first.getByLabel('Quantity').fill('2')
  await first.getByLabel('Price each').fill('450')
  await form.getByRole('button', { name: 'Add item' }).click()
  const second = form.getByRole('group', { name: 'Item 2' })
  await second.getByLabel('Item').fill('Green')
  await second.getByLabel('Price each').fill('60.50')
  await form.getByLabel('Shipping').fill('80')
  await expect(form.getByText('Subtotal $960.50')).toBeVisible()
  await expect(form.getByText('Total $1,040.50')).toBeVisible()
  // Nothing is written until Save
  expect(await database()`select id from order_items where order_id = ${orderId}`).toEqual([])
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form).toBeHidden()
  const lines = receipt.getByRole('list', { name: 'Items' }).getByRole('listitem')
  await expect(lines).toHaveText([/^Chuck2 × \$450\.00\$900\.00$/, /^Green1 × \$60\.50\$60\.50$/])
  await expect(totalOf(page)).toHaveText('$1,040.50')
  await expect(receipt.getByText('Not paid yet.', { exact: true })).toBeVisible()
  expect(await database()`select title, quantity, unit_cents from order_items where order_id = ${orderId} order by position`).toEqual([
    { title: 'Chuck', quantity: 2, unit_cents: 45_000 },
    { title: 'Green', quantity: 1, unit_cents: 6_050 },
  ])
  expect((await database()`select shipping_cents, tax_cents from orders where id = ${orderId}`)[0]).toEqual({ shipping_cents: 8_000, tax_cents: 0 })

  // Opened again it holds what was saved; one line removed and closed without saving asks first, and changes nothing
  await receipt.getByRole('button', { name: 'Edit' }).click()
  await expect(first.getByLabel('Price each')).toHaveValue('$450')
  await second.getByRole('button', { name: 'Remove' }).click()
  await expect(form.getByText('Total $980.00')).toBeVisible()
  await form.getByRole('button', { name: 'Cancel' }).click()
  await expect(form.getByText('You have unsaved changes.')).toBeVisible()
  await form.getByRole('button', { name: 'Discard' }).click()
  await expect(form).toBeHidden()
  expect(await database()`select id from order_items where order_id = ${orderId}`).toHaveLength(2)

  // A to-do in the order's project that is no line's build task: the page says it in one line, with the way to To-dos
  await database()`insert into tasks (id, title, project_id) values (${crypto.randomUUID()}, ${taskTitle}, ${projectId})`
  await page.reload()
  await expect(page.getByText(`Still to do. ${taskTitle}.`)).toBeVisible()
  await expect(page.getByRole('link', { name: 'Open To-dos' })).toHaveAttribute('href', '/tasks')
  // The page has no to-do list, links or notes of its own
  for (const title of ['To-do', 'Links', 'Notes', 'Items', 'Money']) await expect(card(page, title)).toHaveCount(0)

  // The list: on Open under Placed, its money a pill that says Unpaid, with its lines and total. There is no Unpaid tab
  await page.goto('/orders')
  const placed = page.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: 'Placed', exact: true }) })
  const row = placed.getByRole('row').filter({ hasText: name })
  await expect(row).toContainText('$1,040.50')
  await expect(row).toContainText('Chuck, Green')
  await expect(paymentPill(row, number)).toHaveAccessibleName(`Payment of order ${orderNumber(number)}: Unpaid`)
  await expect(page.getByRole('navigation', { name: 'Which orders' }).getByRole('link', { name: /Unpaid/ })).toHaveCount(0)
  await page.getByRole('row').filter({ hasText: name }).getByRole('link', { name: `Order ${orderNumber(number)}` }).click()
  await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`))

  // The customer, one form: renamed, a phone, and the address as its own fields. The name it goes to follows the
  // customer's while the two are the same. The project's name and the to-do's label follow the name
  await card(page, 'Customer').getByRole('button', { name: 'Edit' }).click()
  const customer = page.getByRole('dialog', { name: 'Customer' })
  const address = customer.getByRole('group', { name: 'Address' })
  await expect(address.getByLabel('Ship to')).toHaveValue(name)
  await customer.getByLabel('Name').fill(renamed)
  await expect(address.getByLabel('Ship to')).toHaveValue(renamed)
  await customer.getByLabel('Phone').fill('512-555-0100')
  // An address half typed is refused on its own fields, and nothing is saved
  await address.getByLabel('Street').fill('12 Invented Street')
  await customer.getByRole('button', { name: 'Save' }).click()
  await expect(address.getByText('Write the city.')).toBeVisible()
  expect((await database()`select customer_name from orders where id = ${orderId}`)[0].customer_name).toBe(name)
  await address.getByLabel('Apartment').fill('Apt 4')
  await address.getByLabel('City').fill('Austin')
  await address.getByLabel('State').fill('tx')
  await address.getByLabel('ZIP').fill('78701')
  await customer.getByRole('button', { name: 'Save' }).click()
  await expect(customer).toBeHidden()
  await expect(heading).toBeVisible()
  const facts = card(page, 'Customer')
  await expect(facts.getByText(renamed, { exact: true }).first()).toBeVisible()
  await expect(facts.getByText('512-555-0100')).toBeVisible()
  await expect(facts.getByText('Austin, TX 78701')).toBeVisible()
  // Stored as data (what a label goes to) and as text, together
  const [saved] = await database()`select customer_name, customer_phone, address, ship_to from orders where id = ${orderId}`
  expect(saved).toEqual({
    customer_name: renamed,
    customer_phone: '512-555-0100',
    address: `12 Invented Street\nApt 4\nAustin, TX 78701`,
    ship_to: { name: renamed, address: { line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } },
  })
  expect((await database()`select name from projects where id = ${projectId}`)[0].name).toBe(orderLabel(number, renamed))
  // Opened again the fields hold it; a pickup has no address fields, and saving it as one keeps the address stored
  await facts.getByRole('button', { name: 'Edit' }).click()
  await expect(address.getByLabel('Street')).toHaveValue('12 Invented Street')
  await expect(address.getByLabel('State')).toHaveValue('TX')
  await customer.getByRole('group', { name: 'Delivery' }).getByRole('button', { name: 'Pickup', exact: true }).click()
  await expect(address).toHaveCount(0)
  await customer.getByRole('button', { name: 'Save' }).click()
  await expect(customer).toBeHidden()
  expect((await database()`select delivery, ship_to -> 'address' ->> 'line1' as line1 from orders where id = ${orderId}`)[0]).toEqual({ delivery: 'pickup', line1: '12 Invented Street' })
  await page.goto('/?who=everyone')
  const label = page.getByRole('link', { name: orderLabel(number, renamed), exact: true })
  await expect(label).toHaveAttribute('href', `/orders/${orderId}`)

  // Deleted: the order, its lines, its project and the project's task are gone
  await label.click()
  await expect(heading).toBeVisible()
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
    // The page's whole text is never handed to expect: a failure would print every row the page shows
    const sent = await (await page.request.get(address)).text()
    expect(sent.includes(buildTitle), `${address} names the build task`).toBe(true)
    expect(secrets.filter((secret) => sent.includes(secret)), `what ${address} sent of the project's own text`).toEqual([])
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
  // Only whether the order's own project is offered: the list itself names every project
  expect((await dialog.getByLabel('Project').locator('option').allTextContents()).includes(label)).toBe(false)
  await dialog.getByRole('button', { name: 'Cancel' }).click()

  // Called straight, as the page's own code would: each is refused and nothing changes
  const at = `/orders/${order.id}`
  expect(await callAction(page, baseURL, at, 'orders/actions.ts', 'saveOrderDetails', { id: order.id, customerName: `${PREFIX}taken`, customerEmail: '', customerPhone: '', delivery: 'pickup', channel: '', shipName: '', line1: 'x', line2: '', city: '', state: '', postalCode: '' })).toContain('You cannot do that.')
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
  await expect(page.getByRole('heading', { level: 1, name: `Order ${orderNumber(order.number)}`, exact: true })).toBeVisible()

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
  const receipt = card(page, 'Receipt')
  const status = card(page, 'Status')
  // Not paid, the status has no day to build by; the next step is offered quietly all the same
  await expect(status.getByText(/^Build by/)).toHaveCount(0)
  await expect(receipt.getByText('Not paid yet.', { exact: true })).toBeVisible()
  await receipt.getByRole('button', { name: 'Mark paid' }).click()
  const paying = page.getByRole('dialog', { name: 'Mark paid' })
  await expect(paying.getByLabel('Paid on')).toHaveValue(today)
  await paying.getByLabel('Paid on').fill(paidDay)
  await paying.getByLabel('How').selectOption({ label: 'Transfer' })
  await paying.getByRole('button', { name: 'Mark paid' }).click()
  await expect(paying).toBeHidden()
  await expect(receipt.getByText(`${paidLine(paidDay, 'transfer', today)}.`, { exact: true })).toBeVisible()
  await expect(status.getByText(`Build by ${formatDay(dueDay, today)}`, { exact: true })).toBeVisible()
  await expect(receipt.getByRole('button', { name: 'Mark paid' })).toHaveCount(0)
  // Paid, it has no payment link to offer
  await expect(receipt.getByRole('group', { name: 'Payment link' })).toHaveCount(0)
  await expect(header(page).getByText('Paid', { exact: true })).toBeVisible()
  expect(await paidOf(order.id)).toEqual({ paid: paidDay, via: 'transfer', due: dueDay, cancelled: false })

  // A build task for each line: titled for it, due on the order's day, the build owner's, in the order's project.
  // They are on To-dos and the Schedule: the order's page lists none
  await expect(page.getByText(CHUCK_TASK, { exact: true })).toHaveCount(0)
  await expect(page.getByText(/^Still to do/)).toHaveCount(0)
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
  await page.getByRole('button', { name: CHUCK_TASK, exact: true }).click()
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
  await status.getByRole('button', { name: 'Change', exact: true }).click()
  await status.getByLabel('Build by').fill(later)
  await status.getByRole('button', { name: 'Save' }).click()
  await expect(status.getByText(`Build by ${formatDay(later, today)}`, { exact: true })).toBeVisible()
  expect((await linesOf(order.id)).map((line) => line.due)).toEqual([later, later])

  // One finished (ticked on To-dos): the order is in production by itself. The due day changed again moves only the open one
  await page.goto('/?who=everyone')
  await page.getByRole('checkbox', { name: CHUCK_TASK }).click()
  await expect.poll(async () => (await linesOf(order.id))[0].done).toBe(true)
  await page.goto(`/orders/${order.id}`)
  await expect(currentStep(page)).toHaveText(/^In production/)
  const latest = addDays(dueDay, 20)
  await status.getByRole('button', { name: 'Change', exact: true }).click()
  await status.getByLabel('Build by').fill(latest)
  await status.getByRole('button', { name: 'Save' }).click()
  await expect(status.getByText(`Build by ${formatDay(latest, today)}`, { exact: true })).toBeVisible()
  expect((await linesOf(order.id)).map((line) => [line.title, line.due, line.done])).toEqual([[CHUCK_TASK, later, true], [CHAIRS_TASK, latest, false]])

  // Not paid after all is refused once a task is finished: its dialog says why, and stays
  await page.getByRole('button', { name: 'Order actions' }).click()
  await page.getByRole('menuitem', { name: 'Not paid after all' }).click()
  const unpaying = page.getByRole('dialog', { name: 'Mark this order not paid?' })
  await unpaying.getByRole('button', { name: 'Not paid after all' }).click()
  await unpaying.getByRole('button', { name: 'Mark not paid?' }).click()
  await expect(unpaying.getByText('Work has started. Cancel the order instead.')).toBeVisible()
  expect(await paidOf(order.id)).toEqual({ paid: paidDay, via: 'transfer', due: latest, cancelled: false })
  await unpaying.getByRole('button', { name: 'Keep as paid' }).click()
  await expect(unpaying).toBeHidden()

  // The chairs come from stock after all (the receipt's form, its second line): the line is ready, its open build
  // task is gone, and with nothing left to build the order is Built by itself, its day to build by no longer said
  await receipt.getByRole('button', { name: 'Edit' }).click()
  const form = page.getByRole('dialog', { name: 'Receipt' })
  const chairs = form.getByRole('group', { name: 'Item 2' })
  await expect(chairs.getByLabel('Item')).toHaveValue(`${PREFIX}Mateo chair`)
  await chairs.getByRole('switch', { name: 'From stock' }).click()
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form).toBeHidden()
  await expect(receipt.getByText('4 × $200.00 · From stock')).toBeVisible()
  expect((await linesOf(order.id))[1]).toMatchObject({ state: 'ready', from_stock: true, task: null })
  expect(await tasksIn(order.projectId)).toEqual([{ title: CHUCK_TASK, due: later, done: true }])
  await expect(currentStep(page)).toHaveText(/^Built/)
  await expect(status.getByText(/^Build by/)).toHaveCount(0)

  // Not from stock after all: to build again, with a new build task due on the order's day, and in production again
  await receipt.getByRole('button', { name: 'Edit' }).click()
  await chairs.getByRole('switch', { name: 'From stock' }).click()
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form).toBeHidden()
  await expect(receipt.getByText('4 × $200.00', { exact: true })).toBeVisible()
  expect((await linesOf(order.id))[1]).toMatchObject({ state: 'to_build', from_stock: false, title: CHAIRS_TASK, due: latest, owner: creator.id, done: false })
  await expect(currentStep(page)).toHaveText(/^In production/)
  // A paid order keeps at least one line: with one left, its Remove is off
  await receipt.getByRole('button', { name: 'Edit' }).click()
  await chairs.getByRole('button', { name: 'Remove' }).click()
  await expect(form.getByRole('group', { name: 'Item 1' }).getByRole('button', { name: 'Remove' })).toBeDisabled()
  await form.getByRole('button', { name: 'Cancel' }).click()
  await form.getByRole('button', { name: 'Discard' }).click()
  await expect(form).toBeHidden()

  // Cancelled, for good: said before the second press. The open task goes, the finished one stays
  await page.getByRole('button', { name: 'Order actions' }).click()
  await page.getByRole('menuitem', { name: 'Cancel order' }).click()
  const cancel = page.getByRole('dialog', { name: 'Cancel this order?' })
  await expect(cancel.getByText('This is final.', { exact: false })).toBeVisible()
  await cancel.getByRole('button', { name: 'Cancel order' }).click()
  await cancel.getByRole('button', { name: 'Cancel for good?' }).click()
  await expect(cancel).toBeHidden()
  await expect(header(page).getByText('Cancelled', { exact: true })).toBeVisible()
  expect(await paidOf(order.id)).toEqual({ paid: paidDay, via: 'transfer', due: latest, cancelled: true })
  expect(await tasksIn(order.projectId)).toEqual([{ title: CHUCK_TASK, due: later, done: true }])
  expect((await linesOf(order.id)).map((row) => row.task)).toEqual([chuckTask, null])
  // A cancelled order has no steps to press
  await expect(status).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Order actions' })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('not paid after all asks first: Keep as paid changes nothing, and only the second press clears the paid day and removes the build tasks', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const order = await makeOrder(`${PREFIX}Not paid after all`)
  await addTwoLines(order.id)
  const today = todayInStudio()
  const dueDay = addDays(today, 30)
  await send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay }), null))
  const paid = { paid: today, via: 'cash', due: dueDay, cancelled: false }
  expect(await paidOf(order.id)).toEqual(paid)
  expect(await tasksIn(order.projectId)).toHaveLength(2)

  // A paid order says so by its number and under its total, with the day to build it by
  await page.goto(`/orders/${order.id}`)
  await expect(header(page).getByText('Paid', { exact: true })).toBeVisible()
  await expect(card(page, 'Receipt').getByText(`${paidLine(today, 'cash', today)}.`, { exact: true })).toBeVisible()
  await expect(card(page, 'Status').getByText(`Build by ${formatDay(dueDay, today)}`, { exact: true })).toBeVisible()

  // The menu item only asks: a dialog says what would go, and nothing has changed
  await page.getByRole('button', { name: 'Order actions' }).click()
  await page.getByRole('menuitem', { name: 'Not paid after all' }).click()
  const asking = page.getByRole('dialog', { name: 'Mark this order not paid?' })
  await expect(asking.getByText('The paid day and the due day are cleared. Its build tasks are removed.')).toBeVisible()
  expect(await paidOf(order.id)).toEqual(paid)

  // Keep as paid: closed, and still nothing has changed
  await asking.getByRole('button', { name: 'Keep as paid' }).click()
  await expect(asking).toBeHidden()
  expect(await paidOf(order.id)).toEqual(paid)
  expect(await tasksIn(order.projectId)).toHaveLength(2)

  // Asked again and confirmed: the first press only arms the button, the second marks it not paid
  await page.getByRole('button', { name: 'Order actions' }).click()
  await page.getByRole('menuitem', { name: 'Not paid after all' }).click()
  await asking.getByRole('button', { name: 'Not paid after all' }).click()
  await expect(asking.getByRole('button', { name: 'Mark not paid?' })).toBeVisible()
  expect(await paidOf(order.id)).toEqual(paid)
  await asking.getByRole('button', { name: 'Mark not paid?' }).click()
  await expect(asking).toBeHidden()
  await expect(header(page).getByText('Unpaid', { exact: true })).toBeVisible()
  expect(await paidOf(order.id)).toEqual({ paid: null, via: null, due: null, cancelled: false })
  expect(await tasksIn(order.projectId)).toEqual([])
  // Not paid, it has no day to build by, and Mark paid is back under the total
  await expect(card(page, 'Status').getByText(/^Build by/)).toHaveCount(0)
  await expect(card(page, 'Receipt').getByRole('button', { name: 'Mark paid' })).toBeVisible()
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


// Review focus: a line picked from a product is the order's own. Renaming, repricing and deleting the product
// change no line, total, build task or month on Numbers; deleting it only clears the line's two pointers.
test('a line picked from a product keeps its title, collection and price: the product renamed, repriced, then deleted changes no line, total, build task or Numbers', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const tag = crypto.randomUUID().slice(0, 8)
  const collection = { id: crypto.randomUUID(), title: `${CATALOG}Tables ${tag}`, handle: `e2e-catalog-tables-${tag}` }
  const product = { id: crypto.randomUUID(), title: `${CATALOG}Chuck ${tag}`, handle: `e2e-catalog-chuck-${tag}` }
  const [yellow, green] = [crypto.randomUUID(), crypto.randomUUID()]
  await database().transaction((tx) => [
    tx`insert into catalog_collections (id, handle, title) values (${collection.id}, ${collection.handle}, ${collection.title})`,
    tx`insert into catalog_products (id, handle, title, collection_id, option_names) values (${product.id}, ${product.handle}, ${product.title}, ${collection.id}, '["Color"]'::jsonb)`,
    tx`insert into catalog_variants (id, product_id, position, option_values, price_cents, for_sale) values
      (${yellow}, ${product.id}, 0, '["Yellow"]'::jsonb, 45000, true), (${green}, ${product.id}, 1, '["Green"]'::jsonb, 46000, false)`,
  ])
  const order = await makeOrder(`${PREFIX}Picked ${tag}`)
  const picked = `${product.title}, Yellow`
  const typed = `${PREFIX}Shelf`
  const lines = () => database()`
    select title, collection, quantity, unit_cents as cents, product_id as product, variant_id as variant
    from order_items where order_id = ${order.id} order by position`

  // From products: the product (off the website), then its Yellow (Green says it is not for sale)
  // The picker takes the receipt's dialog over, and hands back a line filled from the product, still open to change
  await page.goto(`/orders/${order.id}`)
  const receipt = card(page, 'Receipt')
  await receipt.getByRole('button', { name: 'Edit' }).click()
  const form = page.getByRole('dialog', { name: 'Receipt' })
  await form.getByRole('button', { name: 'From products' }).click()
  const picker = page.getByRole('dialog', { name: 'Add from products' })
  await picker.getByLabel('Search products').fill(tag)
  await picker.getByRole('button', { name: product.title, exact: true }).click()
  await picker.getByRole('button', { name: 'Choose one' }).click()
  await expect(picker.getByRole('row').filter({ hasText: 'Green' })).toContainText('Not for sale')
  await picker.getByRole('button', { name: 'Yellow', exact: true }).click()
  await expect(picker).toBeHidden()
  const pickedLine = form.getByRole('group', { name: 'Item 1' })
  await expect(pickedLine.getByLabel('Item')).toHaveValue(picked)
  await expect(pickedLine.getByLabel('Price each')).toHaveValue('$450')
  await expect(pickedLine.getByRole('link', { name: 'Product' })).toHaveAttribute('href', `/products/${product.id}`)

  // And one typed by hand; one Save writes both
  await form.getByRole('button', { name: 'Add item' }).click()
  const typedLine = form.getByRole('group', { name: 'Item 2' })
  await typedLine.getByLabel('Item').fill(typed)
  await typedLine.getByLabel('Price each').fill('100')
  await expect(typedLine.getByRole('link', { name: 'Product' })).toHaveCount(0)
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form).toBeHidden()
  const shown = receipt.getByRole('list', { name: 'Items' }).getByRole('listitem')
  await expect(shown).toHaveCount(2)
  await expect(shown.first()).toContainText(picked)
  const added = [
    { title: picked, collection: collection.title, quantity: 1, cents: 45000, product: product.id, variant: yellow },
    { title: typed, collection: '', quantity: 1, cents: 10000, product: null, variant: null },
  ]
  expect(await lines()).toEqual(added)

  // Paid today: a build task for each line, and the month's revenue up by both lines
  const before = await readNumbers(page)
  await page.goto(`/orders/${order.id}`)
  await receipt.getByRole('button', { name: 'Mark paid' }).click()
  const paying = page.getByRole('dialog', { name: 'Mark paid' })
  await paying.getByLabel('How').selectOption({ label: 'Cash' })
  await paying.getByRole('button', { name: 'Mark paid' }).click()
  await expect(paying).toBeHidden()
  await expect(totalOf(page)).toHaveText('$550.00')
  const tasks = [`Build ${picked}`, `Build ${typed}`].sort()
  expect((await tasksIn(order.projectId)).map((task) => task.title)).toEqual(tasks)
  const paid = await readNumbers(page)
  expect(paid.bar - before.bar).toBe(55000)
  expect(paid.revenue - before.revenue).toBe(55000)

  // What the order says now, checked again after each change to the product
  async function unchanged(linked: boolean) {
    expect(await lines()).toEqual(linked ? added : [{ ...added[0], product: null, variant: null }, added[1]])
    expect((await tasksIn(order.projectId)).map((task) => task.title)).toEqual(tasks)
    await page.goto(`/orders/${order.id}`)
    await expect(totalOf(page)).toHaveText('$550.00')
    await expect(shown.first()).toContainText(picked)
    // The form's line still leads to the product while there is one
    await receipt.getByRole('button', { name: 'Edit' }).click()
    await expect(pickedLine.getByLabel('Item')).toHaveValue(picked)
    await expect(form.getByRole('link', { name: 'Product' })).toHaveCount(linked ? 1 : 0)
    await form.getByRole('button', { name: 'Cancel' }).click()
    await expect(form).toBeHidden()
    expect(await readNumbers(page)).toEqual(paid)
  }
  const catalog = (name: string, input: unknown) => callAction(page, baseURL, '/products', 'catalog/actions.ts', name, input)
  const details = { id: product.id, handle: product.handle, collectionId: collection.id, description: '', sizeText: '', productType: '', tags: '' }
  expect(await catalog('saveProductDetails', { ...details, title: `${CATALOG}Chuck renamed ${tag}` })).toContain('"ok":true')
  await unchanged(true)
  expect(await catalog('saveVariant', { id: yellow, values: ['Yellow'], priceCents: 99_900, weightLb: null, forSale: true })).toContain('"ok":true')
  await unchanged(true)
  expect(await catalog('deleteProduct', { id: product.id })).toContain('"ok":true')
  expect(await database()`select id from catalog_products where id = ${product.id}`).toEqual([])
  await unchanged(false)

  // Its variant gone, a receipt that still asks for it adds a line as it was typed, pointing at no product
  const [first, second] = await database()`select id, title, collection, quantity, unit_cents, from_stock from order_items where order_id = ${order.id} order by position`
  const kept = [first, second].map((row) => ({ id: row.id, variantId: null, title: row.title, collection: row.collection, quantity: row.quantity, unitCents: row.unit_cents, fromStock: row.from_stock }))
  // What a form opening now would hold: the save is refused when the order is no longer this (the next test)
  const opened = { lines: kept.map((line) => ({ id: line.id, title: line.title, collection: line.collection, quantity: line.quantity, unitCents: line.unitCents, fromStock: line.fromStock })), shippingCents: 0, taxCents: 0, paid: true }
  const late = { id: null, variantId: yellow, title: `${PREFIX}Late pick`, collection: '', quantity: 1, unitCents: 100, fromStock: true }
  const again = await callAction(page, baseURL, `/orders/${order.id}`, 'orders/actions.ts', 'saveOrderReceipt', { id: order.id, lines: [...kept, late], removed: [], shippingCents: 0, taxCents: 0, opened })
  expect(again).toContain('"ok":true')
  expect((await lines())[2]).toEqual({ title: late.title, collection: '', quantity: 1, cents: 100, product: null, variant: null })
  // A line that is no longer the order's stops the whole save: nothing is written
  const never = crypto.randomUUID()
  const gone = await callAction(page, baseURL, `/orders/${order.id}`, 'orders/actions.ts', 'saveOrderReceipt', { id: order.id, lines: [...kept, { ...kept[0], id: never, title: `${PREFIX}Never` }], removed: [], shippingCents: 9_900, taxCents: 0, opened: { ...opened, lines: [...opened.lines, { ...opened.lines[0], id: never }] } })
  expect(gone).toContain('An item on this order was removed. Close this and open it again.')
  expect(await lines()).toHaveLength(3)
  expect((await database()`select shipping_cents from orders where id = ${order.id}`)[0].shipping_cents).toBe(0)
  expect(errors).toEqual([])
})

test('a Receipt form saved over an order that changed while it was open is refused and writes nothing: another tab\'s save, and a payment in between', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const sql = database()
  const today = todayInStudio()
  const STALE = 'This order changed. Close this and open it again.'
  const order = await makeOrder(`${PREFIX}Stale Stella`)
  const chuck = crypto.randomUUID()
  await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${chuck}, ${order.id}, 0, ${`${PREFIX}Chuck`}, 1, 45000)`
  await sql`update orders set shipping_cents = 1000 where id = ${order.id}`
  const stored = async () => {
    const [row] = await sql`select o.shipping_cents, o.tax_cents, (select unit_cents from order_items where id = ${chuck}) as price from orders o where o.id = ${order.id}`
    return { shipping: row.shipping_cents, tax: row.tax_cents, price: row.price }
  }

  // TWO TABS. Both open the form on $450; the second raises the price and saves
  await page.goto(`/orders/${order.id}`)
  await card(page, 'Receipt').getByRole('button', { name: 'Edit' }).click()
  const form = page.getByRole('dialog', { name: 'Receipt' })
  const other = await context.newPage()
  await other.goto(`/orders/${order.id}`)
  await card(other, 'Receipt').getByRole('button', { name: 'Edit' }).click()
  const otherForm = other.getByRole('dialog', { name: 'Receipt' })
  await otherForm.getByLabel('Price each').fill('500')
  await otherForm.getByRole('button', { name: 'Save' }).click()
  await expect(otherForm).toBeHidden()
  expect(await stored()).toEqual({ shipping: 1000, tax: 0, price: 50000 })
  await other.close()
  // The first, still showing $450, changes only shipping: refused in the form, and the other tab's price stands
  await expect(form.getByLabel('Price each')).toHaveValue('$450')
  await form.getByLabel('Shipping').fill('25')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByText(STALE, { exact: true })).toBeVisible()
  expect(await stored()).toEqual({ shipping: 1000, tax: 0, price: 50000 })
  // The refusal brought the page what is there now; closed and opened again the form shows it, and saves
  await form.getByRole('button', { name: 'Cancel' }).click()
  await form.getByRole('button', { name: 'Discard' }).click()
  await expect(totalOf(page)).toHaveText('$510.00')
  await card(page, 'Receipt').getByRole('button', { name: 'Edit' }).click()
  await expect(form.getByLabel('Price each')).toHaveValue('$500')
  await form.getByLabel('Shipping').fill('25')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form).toBeHidden()
  expect(await stored()).toEqual({ shipping: 2500, tax: 0, price: 50000 })

  // A PAYMENT IN BETWEEN. The form is open on the unpaid order; it is paid, and the payment sets its tax; the form's old tax is not written back
  await card(page, 'Receipt').getByRole('button', { name: 'Edit' }).click()
  await sql`update orders set paid_day = ${today}, paid_via = 'stripe', due_day = ${addDays(today, 30)}, tax_cents = 4331, stripe_paid_cents = 56831, stripe_paid_at = now() where id = ${order.id}`
  await form.getByLabel('Shipping').fill('30')
  await form.getByRole('button', { name: 'Save' }).click()
  await expect(form.getByText(STALE, { exact: true })).toBeVisible()
  expect(await stored()).toEqual({ shipping: 2500, tax: 4331, price: 50000 })
  // Opened again, the form knows Stripe paid it: the warning the design promises is shown before the save
  await form.getByRole('button', { name: 'Cancel' }).click()
  await form.getByRole('button', { name: 'Discard' }).click()
  await expect(totalOf(page)).toHaveText('$568.31')
  await card(page, 'Receipt').getByRole('button', { name: 'Edit' }).click()
  await expect(form.getByLabel('Tax')).toHaveValue('$43.31')
  await form.getByLabel('Shipping').fill('30')
  await expect(form.getByText('Stripe took $568.31. This makes the total $573.31. Nothing is charged or refunded here.')).toBeVisible()
  await form.getByRole('button', { name: 'Cancel' }).click()
  await form.getByRole('button', { name: 'Discard' }).click()

  // THE CUSTOMER FORM, the same: its address is changed elsewhere (the label's own change, another tab) while it is open
  await card(page, 'Customer').getByRole('button', { name: 'Edit' }).click()
  const customer = page.getByRole('dialog', { name: 'Customer' })
  const address = '12 Invented Street\nAustin, TX 78701'
  await sql`update orders set address = ${address}, ship_to = ${JSON.stringify({ name: '', address: { line1: '12 Invented Street', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } })}::jsonb where id = ${order.id}`
  await customer.getByLabel('Phone').fill('512-555-0100')
  await customer.getByRole('button', { name: 'Save' }).click()
  await expect(customer.getByText(STALE, { exact: true })).toBeVisible()
  expect(await sql`select customer_phone, address from orders where id = ${order.id}`).toEqual([{ customer_phone: null, address }])
  await customer.getByRole('button', { name: 'Cancel' }).click()
  await customer.getByRole('button', { name: 'Discard' }).click()
  await expect(card(page, 'Customer')).toContainText('12 Invented Street')
  await card(page, 'Customer').getByRole('button', { name: 'Edit' }).click()
  await expect(customer.getByLabel('Street')).toHaveValue('12 Invented Street')
  await customer.getByLabel('Phone').fill('512-555-0100')
  await customer.getByRole('button', { name: 'Save' }).click()
  await expect(customer).toBeHidden()
  expect(await sql`select customer_phone, address from orders where id = ${order.id}`).toEqual([{ customer_phone: '512-555-0100', address }])
  expect(errors).toEqual([])
})

test("Stripe's states, from rows written straight in: a clearing order in Open with its tag, asking before Mark paid on the list and on its page; one Stripe paid offers Refund and no way back by hand, one paid by hand that Stripe also took money for has no money menu; one refunded in full in To make, on the Schedule and its own page with Refunded", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const today = todayInStudio()
  const sql = database()

  // Clearing: not paid, a bank payment started yesterday
  const clearing = await makeOrder(`${PREFIX}Clearing Cleo`)
  await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${clearing.id}, 0, ${`${PREFIX}Chuck`}, 1, 45000)`
  await sql`update orders set payment_pending_at = now() - interval '1 day' where id = ${clearing.id}`
  // Refunded in full: Stripe paid $450 today and gave all of it back; its line is still to build
  const refunded = await makeOrder(`${PREFIX}Refunded Rae`)
  await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${refunded.id}, 0, ${`${PREFIX}Green`}, 1, 45000)`
  await sql`update orders set paid_day = ${today}, paid_via = 'stripe', due_day = ${addDays(today, 30)},
    stripe_paid_cents = 45000, stripe_paid_at = now(), refunded_cents = 45000 where id = ${refunded.id}`

  // Paid by Stripe, nothing refunded: Stripe holds its money
  const held = await makeOrder(`${PREFIX}Held Hal`)
  await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${held.id}, 0, ${`${PREFIX}Mateo`}, 1, 45000)`
  await sql`update orders set paid_day = ${today}, paid_via = 'stripe', due_day = ${addDays(today, 30)}, stripe_paid_cents = 45000, stripe_paid_at = now() where id = ${held.id}`
  // Paid in cash, and Stripe took the money too (a stray payment): Stripe holds money that is not the order's payment
  const stray = await makeOrder(`${PREFIX}Stray Sam`)
  await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${stray.id}, 0, ${`${PREFIX}Mateo`}, 1, 45000)`
  await sql`update orders set paid_day = ${today}, paid_via = 'cash', due_day = ${addDays(today, 30)}, stripe_paid_cents = 45000, stripe_paid_at = now() where id = ${stray.id}`

  // The list: all under Placed (money is never a group), each with its tag
  await page.goto('/orders')
  const group = (label: string) => page.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: label, exact: true }) })
  const listRow = (label: string, number: number) => group(label).getByRole('row').filter({ has: page.getByRole('link', { name: `Order ${orderNumber(number)}`, exact: true }) })
  await expect(paymentPill(listRow('Placed', clearing.number), clearing.number)).toHaveAccessibleName(`Payment of order ${orderNumber(clearing.number)}: Payment clearing`)
  await expect(paymentPill(listRow('Placed', refunded.number), refunded.number)).toHaveAccessibleName(`Payment of order ${orderNumber(refunded.number)}: Refunded`)
  for (const label of ['Refunded', 'Unpaid', 'Payment clearing']) await expect(page.getByRole('heading', { level: 4, name: label })).toHaveCount(0)
  // While Stripe holds an order's money there is no way back by hand. The order Stripe paid offers Refund... and
  // nothing else (tests/e2e/refund.spec.ts presses it)
  await paymentPill(listRow('Placed', held.number), held.number).click()
  await expect(page.getByRole('menuitemradio')).toHaveText(['Paid', 'Refund...'])
  await page.keyboard.press('Escape')
  // Money Stripe took on an order paid by hand is refunded in Stripe: its tag is plain, with no menu
  await expect(listRow('Placed', stray.number).getByText('Paid', { exact: true })).toBeVisible()
  await expect(paymentPill(listRow('Placed', stray.number), stray.number)).toHaveCount(0)
  await expect(listRow('Placed', stray.number).getByRole('button')).toHaveAccessibleName(`Status of order ${orderNumber(stray.number)}: Placed`)
  // The clearing order's tag offers Mark paid..., which asks the page's own question first; Keep waiting leaves it as it was
  await paymentPill(page, clearing.number).click()
  await expect(page.getByRole('menuitemradio')).toHaveText(['Payment clearing', 'Mark paid...'])
  await page.getByRole('menuitemradio', { name: 'Mark paid...', exact: true }).click()
  const fromList = page.getByRole('dialog', { name: `Mark order ${orderNumber(clearing.number)} paid` })
  await expect(fromList.getByText('A bank payment is clearing. Mark it paid anyway?')).toBeVisible()
  await fromList.getByRole('button', { name: 'Keep waiting' }).click()
  await expect(fromList).toBeHidden()
  expect((await paidOf(clearing.id)).paid).toBeNull()
  await expect(page).toHaveURL(/\/orders$/)

  // The Schedule keeps the refunded order's line, marked
  await page.goto('/orders/schedule')
  const scheduleRow = page.getByRole('row').filter({ hasText: `${PREFIX}Green` })
  await expect(scheduleRow.getByText('Refunded', { exact: true })).toBeVisible()
  await expect(page.getByRole('row').filter({ hasText: `${PREFIX}Chuck` })).toHaveCount(0)

  // Its own page: the Refunded mark, paid by Stripe, what was refunded
  await page.goto(`/orders/${refunded.id}`)
  await expect(header(page).getByText('Refunded', { exact: true })).toBeVisible()
  const money = card(page, 'Receipt')
  // (written straight in: no event recorded the refund, so its day is not known)
  await expect(money.getByRole('group', { name: 'Payment', exact: true })).toHaveText(`Refunded${paidLine(today, 'stripe', today)}. Refunded $450.00.`)

  // The clearing order asks before Mark paid; Keep waiting leaves it as it was
  await page.goto(`/orders/${clearing.id}`)
  await expect(header(page).getByText('Payment clearing', { exact: true })).toBeVisible()
  await card(page, 'Receipt').getByRole('button', { name: 'Mark paid' }).click()
  const asking = page.getByRole('dialog', { name: 'Mark paid' })
  await expect(asking.getByText('A bank payment is clearing. Mark it paid anyway?')).toBeVisible()
  await asking.getByRole('button', { name: 'Keep waiting' }).click()
  await expect(asking).toBeHidden()
  expect((await paidOf(clearing.id)).paid).toBeNull()
  // While it clears it cannot be deleted: the menu offers Cancel order alone
  await page.getByRole('button', { name: 'Order actions' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Cancel order'])
  await page.keyboard.press('Escape')
  // Stop waiting asks, then the order reads Unpaid
  await card(page, 'Receipt').getByRole('button', { name: 'Stop waiting' }).click()
  const stopping = page.getByRole('dialog', { name: 'Stop waiting' })
  await expect(stopping.getByText('Stop waiting for this bank payment? If it arrives later, the order is still marked paid.')).toBeVisible()
  await stopping.getByRole('button', { name: 'Stop waiting' }).click()
  await expect(stopping).toBeHidden()
  await expect(header(page).getByText('Unpaid', { exact: true })).toBeVisible()
  expect((await sql`select payment_pending_at from orders where id = ${clearing.id}`)[0].payment_pending_at).toBeNull()
  await expect(card(page, 'Receipt').getByRole('button', { name: 'Stop waiting' })).toHaveCount(0)
  expect(errors).toEqual([])
})

// Labs' customer links. Each test invents its link's rows in labs' `shared_designs` (ids `shr_e2e…`, the customer
// `E2E links: …`) on the tests' own database only, and removes them after, with the order each made, its project
// and tasks (deleteE2ELinks). Nothing else here writes `shared_designs`; the app only reads it.
test.describe("labs' customer links", () => {
  test.beforeAll(deleteE2ELinks)
  test.afterEach(deleteE2ELinks)

  /** A fresh token shaped like labs' (22 url-safe characters). */
  const tokenOf = () => `e2eLinks${crypto.randomUUID().replace(/-/g, '').slice(0, 14)}`
  /** The invented rows, read back whole: what the app must leave exactly as it found them. */
  const inventedRows = () => database()`select * from shared_designs where left(id, 7) = 'shr_e2e' order by id`
  /** The order's lines as stored, in their order. */
  const itemsOf = (orderId: string) =>
    database()`select title, quantity, unit_cents, from_stock, state from order_items where order_id = ${orderId} order by position`

  test('a paid link shows on Orders with Add to orders, and becomes one paid order with its build task; labs\' rows untouched', async ({ page, context, baseURL }) => {
    await context.addCookies([await sessionCookie(admin, baseURL)])
    const errors = errorsOf(page)
    const name = `${LINKS_PREFIX}Test Customer`
    const token = tokenOf()
    // Option 1 revoked, option 2 paid: the link reads paid, and the order is option 2's alone
    await insertE2ELink({ id: `shr_e2e_${token}_1`, token, optionNumber: 1, status: 'revoked', customerName: name, priceCents: 60_000, variant: 'console', finish: 'Oak', paidAt: null })
    await insertE2ELink({ id: `shr_e2e_${token}_2`, token, optionNumber: 2, customerName: name, priceCents: 55_000, variant: 'console', finish: 'Walnut' })
    const before = await inventedRows()

    await page.goto('/orders')
    const links = card(page, 'Customer links')
    const row = links.getByRole('row').filter({ hasText: name })
    await expect(row.getByText('Paid', { exact: true })).toBeVisible()
    await expect(row.getByText('Custom console, Walnut')).toBeVisible()
    await expect(row.getByText('$550')).toBeVisible()
    await row.getByRole('button', { name: 'Add to orders' }).click()
    await expect(row.getByRole('link', { name: /^Order #\d{4,}$/ })).toBeVisible()
    await expect(row.getByRole('button', { name: 'Add to orders' })).toHaveCount(0)

    const [order] = await database()`
      select id, number, source, customer_name, shipping_cents, tax_cents, placed_day::text as placed, paid_day::text as paid, paid_via,
        due_day::text as due, project_id
      from orders where share_token = ${token}`
    expect(order).toMatchObject({ source: 'custom_link', customer_name: name, shipping_cents: 0, tax_cents: 0, placed: '2026-12-02', paid: '2026-12-02', paid_via: 'other' })
    expect(order.due).not.toBeNull()
    await expect(row.getByRole('link', { name: `Order ${orderNumber(Number(order.number))}`, exact: true })).toHaveAttribute('href', `/orders/${order.id}`)
    expect(await itemsOf(String(order.id))).toEqual([{ title: 'Custom console, Walnut', quantity: 1, unit_cents: 55_000, from_stock: false, state: 'to_build' }])
    expect(await tasksIn(String(order.project_id))).toEqual([{ title: 'Build Custom console, Walnut', due: order.due, done: false }])
    expect((await database()`select name from projects where id = ${order.project_id}`)[0].name).toBe(orderLabel(Number(order.number), name))
    expect(await inventedRows()).toEqual(before)

    // Its own page: paid, the one line
    await row.getByRole('link', { name: `Order ${orderNumber(Number(order.number))}`, exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: `Order ${orderNumber(Number(order.number))}`, exact: true })).toBeVisible()
    await expect(card(page, 'Customer').getByText(name, { exact: true })).toBeVisible()
    await expect(card(page, 'Receipt').getByText('Custom console, Walnut')).toBeVisible()
    expect(errors).toEqual([])
  })

  test('a link\'s order whose pay takes nothing is not left behind unpaid: newOrderPaid fails the whole transaction', async () => {
    const token = tokenOf()
    const orderId = crypto.randomUUID()
    const projectId = crypto.randomUUID()
    const lineId = crypto.randomUUID()
    const name = `${LINKS_PREFIX}Test Customer`
    // The action's own transaction, its pay made to take nothing (a condition that never holds)
    const statements = [
      ...newOrderRows({ id: orderId, projectId, source: 'custom_link', customerName: name, placedDay: '2026-12-02', shareToken: token }),
      addLine({ id: lineId, orderId, title: 'Custom console, Walnut', unitCents: 55_000 }),
      saveLine({ id: lineId, title: 'Custom console, Walnut', collection: 'Warped', quantity: 1, unitCents: 55_000, fromStock: false }),
      ...orderWrite(orderId, payOrder({ id: orderId, paidDay: '2026-12-02', paidVia: 'other', dueDay: '2027-01-01' }, sql`false`), null),
      newOrderPaid(orderId),
    ]
    await expect(send(statements)).rejects.toMatchObject({ code: '22012' })
    expect(await database()`select id from orders where id = ${orderId} or share_token = ${token}`).toEqual([])
    expect(await database()`select id from projects where id = ${projectId}`).toEqual([])
    expect(await database()`select id from order_items where id = ${lineId}`).toEqual([])
  })

  test('two Add to orders at once, both past the check: the token\'s uniqueness lets one order through, the other writes nothing and answers it', async ({ page, context, baseURL }) => {
    test.setTimeout(60_000)
    await context.addCookies([await sessionCookie(admin, baseURL)])
    const name = `${LINKS_PREFIX}Test Customer`
    const token = tokenOf()
    const render = { items: [{ description: `${LINKS_PREFIX}Birch sheet`, quantity: 4, unitCents: 12_000 }, { description: `${LINKS_PREFIX}Cutting`, quantity: 1, unitCents: 2_500 }] }
    await insertE2ELink({ id: `shr_e2e_${token}`, token, customerName: name, priceCents: 50_500, shippingCents: 3_000, variant: 'materials', finish: 'Birch', render })
    const before = await inventedRows()

    // A session of the test's own holds an order with this token, not committed: both presses read no order,
    // build their transaction and stop at the token's unique index. Rolled back, one goes through and the other
    // meets the first's token
    const holder = new Client({ connectionString: e2eDatabaseAddress() })
    holder.on('error', () => {})
    await holder.connect()
    try {
      await holder.query('begin')
      const projectId = crypto.randomUUID()
      await holder.query(`insert into projects (id, name) values ($1, '')`, [projectId])
      await holder.query(`insert into orders (id, source, customer_name, placed_day, project_id, share_token) values ($1, 'custom_link', $2, '2026-12-02', $3, $4)`, [
        crypto.randomUUID(), `${LINKS_PREFIX}held`, projectId, token,
      ])
      const pid = Number((await holder.query('select pg_backend_pid() as pid')).rows[0].pid)
      const press = () => callAction(page, baseURL, '/orders', 'payments/actions.ts', 'addLinkToOrders', { token }, { data: true })
      const presses = Promise.all([press(), press()])
      const waiting = async () =>
        Number((await database()`select count(*)::int as n from pg_stat_activity a where a.wait_event_type = 'Lock' and (
          ${pid}::int = any(pg_blocking_pids(a.pid))
          or exists (select 1 from unnest(pg_blocking_pids(a.pid)) as b(pid) where ${pid}::int = any(pg_blocking_pids(b.pid))))`)[0].n)
      await expect.poll(waiting, { message: 'both presses waiting on the held token', timeout: 20_000 }).toBe(2)
      await holder.query('rollback')
      const answers = await presses

      const made = await database()`select id, number, paid_via, shipping_cents, paid_day::text as paid, project_id from orders where share_token = ${token}`
      expect(made).toHaveLength(1)
      expect(made[0]).toMatchObject({ paid_via: 'other', shipping_cents: 3_000, paid: '2026-12-02' })
      // Each action's own answer is the one order (its data is the order's id and number, and whether it was there):
      // one press made it, the other says it was already made
      const answered = (already: boolean) => `{"ok":true,"data":{"id":"${made[0].id}","number":${made[0].number},"already":${already}}}`
      expect(answers.filter((answer) => answer.includes(answered(false)))).toHaveLength(1)
      expect(answers.filter((answer) => answer.includes(answered(true)))).toHaveLength(1)
      // One order's worth of rows: its lines from stock and ready, no build task, one project
      expect(await itemsOf(String(made[0].id))).toEqual([
        { title: `${LINKS_PREFIX}Birch sheet`, quantity: 4, unit_cents: 12_000, from_stock: true, state: 'ready' },
        { title: `${LINKS_PREFIX}Cutting`, quantity: 1, unit_cents: 2_500, from_stock: true, state: 'ready' },
      ])
      expect(await tasksIn(String(made[0].project_id))).toEqual([])
      expect(await database()`select id from projects where name like ${`% · ${name}`}`).toEqual([{ id: made[0].project_id }])
      expect(await database()`select id from projects where id = ${projectId}`).toEqual([])
      expect(await inventedRows()).toEqual(before)
    } finally {
      await holder.end().catch(() => {})
    }
  })
})
