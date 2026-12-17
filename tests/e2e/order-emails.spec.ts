import { expect, test, type Page } from '@playwright/test'
import { E2E_STORE_SITE_URL } from '../../scripts/e2eEnv'
import { addDays, todayInStudio } from '@/kit/days'
import { orderNumber, type Delivery, type OrderStep } from '@/orders/order'
import { orderWrite, payOrder } from '@/orders/statements'
import { actionAnswer } from './actionAnswer'
import { e2eDatabase as database } from './database'
import { PREFIX, addTwoLines, card, errorsOf, makeOrder, ownRows, send } from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// The emails an order's page sends by a press, and its receipt link (src/orders/emailActions.ts, ReceiptLinkCard,
// ReadyDialog, the Status card's offer). The rows are the order specs' ("E2E orders: …", cleaned up by ./orders;
// an order's email rows go with it). Every address is an @example.test one. The run has no mail key
// (scripts/e2eEnv.ts), so nothing here can send: a press queues its row, and the answer says email is not set up.
ownRows()

const NOT_SET_UP = 'Email is not set up on this machine.'
const emailAct = (page: Page, baseURL: string | undefined, input: unknown) => actionAnswer(page, baseURL, '/orders', 'orders/emailActions.ts', 'emailOrder', input)
const mailOf = (orderId: string) => database()`select id, kind, to_email as to, status, error, shipment_id from order_emails where order_id = ${orderId} order by kind`

/** A paid order with two lines, at a step, with an invented email address and its own receipt link. */
async function orderAt(name: string, at: { delivery?: Delivery; step?: OrderStep | null; email?: boolean; token?: boolean; paid?: boolean } = {}) {
  const sql = database()
  const order = await makeOrder(`${PREFIX}${name}`)
  await addTwoLines(order.id)
  const today = todayInStudio()
  if (at.paid !== false) await send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))
  const token = at.token === false ? null : `e2e${crypto.randomUUID().replaceAll('-', '')}`.slice(0, 32)
  const email = at.email === false ? '' : `e2e-order-${crypto.randomUUID().slice(0, 8)}@example.test`
  await sql`update orders set delivery = ${at.delivery ?? 'shipping'}, step = ${at.step ?? null}, customer_email = ${email}, status_token = ${token} where id = ${order.id}`
  return { ...order, token, email }
}

test('the Receipt link card: the order\'s page on the website to copy; Email the receipt asks first, queues one row to the order\'s address, and each ask after is a new send', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  const errors = errorsOf(page)
  const order = await orderAt('Receipt link')
  await page.goto(`/orders/${order.id}`)
  const receipt = card(page, 'Receipt link')
  const address = `${E2E_STORE_SITE_URL}/order/${order.token}`
  await expect(receipt.getByLabel('Receipt link')).toHaveValue(address)
  await expect(receipt.getByLabel('Receipt link')).toHaveAttribute('readonly', '')
  await receipt.getByRole('button', { name: 'Copy link' }).click()
  await expect(page.getByText('Link copied.')).toBeVisible()
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(address)

  // One press only asks; nothing is queued until the second
  await receipt.getByRole('button', { name: 'Email the receipt' }).click()
  await expect(receipt.getByRole('button', { name: 'Send it?' })).toBeVisible()
  expect(await mailOf(order.id)).toEqual([])
  await receipt.getByRole('button', { name: 'Send it?' }).click()
  await expect(receipt.getByText(NOT_SET_UP)).toBeVisible()
  const [first, ...rest] = await mailOf(order.id)
  expect(rest).toEqual([])
  expect(first).toMatchObject({ kind: 'receipt', to: order.email, status: 'queued', error: null, shipment_id: null })
  await expect(receipt.getByRole('link', { name: 'Receipt waiting' })).toHaveAttribute('href', '/emails')

  // Sent already (as the sender would have left it), it can be asked for again: the row is made new, so it is a new send
  await database()`update order_emails set status = 'sent', resend_id = 're_e2e', sent_at = '2026-12-10T20:00:00Z' where id = ${first.id}`
  await page.reload()
  await expect(receipt.getByRole('link', { name: 'Receipt last emailed 12/10' })).toBeVisible()
  await receipt.getByRole('button', { name: 'Email the receipt' }).click()
  await receipt.getByRole('button', { name: 'Send it?' }).click()
  await expect(receipt.getByRole('link', { name: 'Receipt waiting' })).toBeVisible()
  const [again, ...more] = await mailOf(order.id)
  expect(more).toEqual([])
  expect(again).toMatchObject({ kind: 'receipt', to: order.email, status: 'queued' })
  expect(again.id).not.toBe(first.id)

  // The Emails tab's log has it, named in words, with the order's number as the office writes it
  await page.goto('/emails')
  const row = page.getByRole('row').filter({ hasText: order.email })
  await expect(row).toContainText('Receipt')
  await expect(row).toContainText('Waiting')
  await expect(row.getByRole('link', { name: `Order ${orderNumber(order.number)}` })).toHaveAttribute('href', `/orders/${order.id}`)
  expect(errors).toEqual([])
})

test('the Receipt link card says why there is no link or no email: an order with no link yet, one with no email address, a cancelled one', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const noLink = await orderAt('Receipt no link', { token: false })
  await page.goto(`/orders/${noLink.id}`)
  const receipt = card(page, 'Receipt link')
  await expect(receipt.getByText('This order has no receipt link yet.')).toBeVisible()
  await expect(receipt.getByRole('button', { name: 'Copy link' })).toHaveCount(0)
  await expect(receipt.getByRole('button', { name: 'Email the receipt' })).toHaveCount(0)

  const noEmail = await orderAt('Receipt no email', { email: false })
  await page.goto(`/orders/${noEmail.id}`)
  await expect(receipt.getByRole('button', { name: 'Email the receipt' })).toBeDisabled()
  await expect(receipt.getByText('This order has no email address.')).toBeVisible()
  await expect(receipt.getByRole('button', { name: 'Copy link' })).toBeEnabled()

  // An order not paid has its receipt too (it says what is due)
  const unpaid = await orderAt('Receipt unpaid', { paid: false })
  await page.goto(`/orders/${unpaid.id}`)
  await expect(receipt.getByRole('button', { name: 'Email the receipt' })).toBeEnabled()

  const cancelled = await orderAt('Receipt cancelled')
  await database()`update orders set cancelled_at = now() where id = ${cancelled.id}`
  await page.goto(`/orders/${cancelled.id}`)
  await expect(receipt.getByLabel('Receipt link')).toHaveValue(`${E2E_STORE_SITE_URL}/order/${cancelled.token}`)
  await expect(receipt.getByRole('button', { name: 'Email the receipt' })).toHaveCount(0)
  expect(await mailOf(noEmail.id)).toEqual([])
})

test('no step mails by itself; the Status card offers the email about the step the order is at, asks first, and it goes once', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const order = await orderAt('Step email')
  await page.goto(`/orders/${order.id}`)
  const status = card(page, 'Status')
  const current = status.getByRole('list', { name: 'Status of the order' }).locator('button[aria-current="step"]')
  // Placed offers none
  await expect(status.getByRole('button', { name: 'Email the customer' })).toHaveCount(0)

  // In production is saved at once and mails nothing; the email is only offered
  await status.getByRole('button', { name: 'Mark in production' }).click()
  await expect(current).toHaveText('In production')
  await expect(status.getByRole('button', { name: 'Email the customer' })).toBeVisible()
  await expect(status.getByText('Tells them the order is in production.')).toBeVisible()
  expect(await mailOf(order.id)).toEqual([])

  await status.getByRole('button', { name: 'Email the customer' }).click()
  expect(await mailOf(order.id)).toEqual([])
  await status.getByRole('button', { name: 'Send it?' }).click()
  await expect(status.getByText(NOT_SET_UP)).toBeVisible()
  expect(await mailOf(order.id)).toMatchObject([{ kind: 'in_production', to: order.email, status: 'queued', error: null, shipment_id: null }])
  // It waits (the run has no mail key): the line says so, leads to the Emails tab, and it can be sent now
  await expect(status.getByRole('link', { name: 'Customer email waiting' })).toHaveAttribute('href', '/emails')
  await expect(status.getByRole('button', { name: 'Send it now' })).toBeVisible()
  // Asked again, the same row is the one sent: never a second
  const [{ id: first }] = await mailOf(order.id)
  await status.getByRole('button', { name: 'Send it now' }).click()
  await status.getByRole('button', { name: 'Send it?' }).click()
  await expect(status.getByText(NOT_SET_UP)).toBeVisible()
  expect((await mailOf(order.id)).map((row) => row.id)).toEqual([first])

  // Once sent (as the sender would have left it) there is nothing to press
  await database()`update order_emails set status = 'sent', sent_at = '2026-12-10T20:00:00Z' where id = ${first}`
  await page.reload()
  await expect(status.getByRole('link', { name: 'Customer email sent 12/10' })).toBeVisible()
  await expect(status.getByRole('button', { name: /Email the customer|Send it now/ })).toHaveCount(0)
  // Asked for all the same by a crafted call: refused, and the sent row stands alone. (This run has no mail key, and the
  // sender says that before it looks at the row; with a key the words are "sent or being sent already": emailActions.test.ts)
  expect(await emailAct(page, baseURL, { id: order.id, kind: 'in_production' })).toContain('"ok":false')
  expect(await mailOf(order.id)).toMatchObject([{ id: first, kind: 'in_production', status: 'sent' }])

  // Built: saved at once, nothing mailed, its own email offered
  await status.getByRole('button', { name: 'Mark built' }).click()
  await expect(current).toHaveText('Built')
  await expect(status.getByRole('button', { name: 'Email the customer' })).toBeVisible()
  await expect(status.getByText('Tells them the order is built.')).toBeVisible()
  expect((await mailOf(order.id)).map((row) => row.kind)).toEqual(['in_production'])
  expect(errors).toEqual([])
})

test('Ready for pickup asks whether to email the customer, on the order\'s page and in the list; unticked, or with no email address, nothing is queued', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const stepOf = async (id: string) => (await database()`select step from orders where id = ${id}`)[0].step

  // On the order's page: the tick is on to start
  const ticked = await orderAt('Ready ticked', { delivery: 'pickup', step: 'built' })
  await page.goto(`/orders/${ticked.id}`)
  const status = card(page, 'Status')
  await status.getByRole('button', { name: 'Mark ready for pickup...' }).click()
  const dialog = page.getByRole('dialog', { name: `Order ${orderNumber(ticked.number)} ready for pickup` })
  await expect(dialog.getByRole('switch', { name: 'Email the customer' })).toBeChecked()
  // Nothing is saved until it is answered, and Cancel leaves it at Built
  expect(await stepOf(ticked.id)).toBe('built')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  expect(await stepOf(ticked.id)).toBe('built')
  expect(await mailOf(ticked.id)).toEqual([])
  // The step itself asks the same
  await status.getByRole('list', { name: 'Status of the order' }).getByRole('button', { name: 'Ready for pickup', exact: true }).click()
  await dialog.getByRole('button', { name: 'Mark ready' }).click()
  await expect(dialog).toBeHidden()
  // The order is ready whatever became of the email, and the toast says the email did not go
  await expect(page.getByText(`Ready for pickup. The email did not go: ${NOT_SET_UP}`)).toBeVisible()
  expect(await stepOf(ticked.id)).toBe('ready_for_pickup')
  expect(await mailOf(ticked.id)).toMatchObject([{ kind: 'ready_for_pickup', to: ticked.email, status: 'queued', shipment_id: null }])
  await expect(status.getByRole('link', { name: 'Customer email waiting' })).toBeVisible()

  // In the list: the choice ends in three dots and opens the same dialog; unticked, the step alone is saved
  const unticked = await orderAt('Ready unticked', { delivery: 'pickup', step: 'built' })
  const noEmail = await orderAt('Ready no email', { delivery: 'pickup', step: 'built', email: false })
  await page.goto('/orders')
  const menu = (order: { number: number }) => page.getByLabel(`Status of order ${orderNumber(order.number)}`, { exact: true })
  await menu(unticked).selectOption({ label: 'Ready for pickup...' })
  const listDialog = page.getByRole('dialog', { name: `Order ${orderNumber(unticked.number)} ready for pickup` })
  await listDialog.getByRole('switch', { name: 'Email the customer' }).click()
  await listDialog.getByRole('button', { name: 'Mark ready' }).click()
  await expect(listDialog).toBeHidden()
  await expect.poll(() => stepOf(unticked.id)).toBe('ready_for_pickup')
  expect(await mailOf(unticked.id)).toEqual([])
  // With no email address there is nothing to ask: no dots, saved at once
  await menu(noEmail).selectOption({ label: 'Ready for pickup' })
  await expect.poll(() => stepOf(noEmail.id)).toBe('ready_for_pickup')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(await mailOf(noEmail.id)).toEqual([])
  expect(errors).toEqual([])
})

test('emailOrder refuses what it should, and writes nothing: a creator, a kind that is not the office\'s, an order not at the step, cancelled, with no email address, gone', async ({ page, context, baseURL }) => {
  // Only this test's own orders' rows: another spec running beside it queues emails of its own
  const before = async () => Number((await database()`select count(e.id)::int as n from order_emails e join orders o on o.id = e.order_id where o.customer_name like ${`${PREFIX}Email refused%`}`)[0].n)
  const order = await orderAt('Email refused', { step: 'in_production' })
  const count = await before()
  expect(count).toBe(0)

  await context.addCookies([await sessionCookie(creator, baseURL)])
  expect(await emailAct(page, baseURL, { id: order.id, kind: 'receipt' })).not.toContain('"ok":true')
  expect(await before()).toBe(count)

  await context.clearCookies()
  await context.addCookies([await sessionCookie(admin, baseURL)])
  // The confirmation and the shipped email are never queued by hand
  for (const kind of ['confirmation', 'shipped', 'welcome']) expect(await emailAct(page, baseURL, { id: order.id, kind })).toContain('"ok":false')
  // A step it is not at (a stale tab), and a pickup's email for an order that ships
  expect(await emailAct(page, baseURL, { id: order.id, kind: 'built' })).toContain('This order is not at that step now.')
  expect(await emailAct(page, baseURL, { id: order.id, kind: 'ready_for_pickup' })).toContain('This order is not at that step now.')
  expect(await emailAct(page, baseURL, { id: crypto.randomUUID(), kind: 'receipt' })).toContain('That order is gone.')

  const noEmail = await orderAt('Email refused no address', { step: 'in_production', email: false })
  expect(await emailAct(page, baseURL, { id: noEmail.id, kind: 'in_production' })).toContain('This order has no email address.')
  await database()`update orders set cancelled_at = now() where id = ${order.id}`
  expect(await emailAct(page, baseURL, { id: order.id, kind: 'in_production' })).toContain('This order is cancelled.')
  expect(await emailAct(page, baseURL, { id: order.id, kind: 'receipt' })).toContain('This order is cancelled.')
  expect(await before()).toBe(count)
})
