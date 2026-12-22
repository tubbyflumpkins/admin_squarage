import { expect, test, type Page } from '@playwright/test'
import { todayInStudio } from '@/kit/days'
import { orderNumber } from '@/orders/order'
import { REFUND_REFUSED, REFUND_UNDONE, refundKey } from '@/payments/refund'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import type { PaidWith } from '../../scripts/fakeStripe'
import { fakeStripe } from './fakeStripe'
import { callAction, card, errorsOf, makeOrder, paymentPill, pickFrom } from './orders'
import { sessionCookie } from './session'
import { unique } from './stripeEvents'
import { admin, creator } from './users'

// Refund, on an order Stripe paid, with Stripe stood in by the run's fake (scripts/fakeStripe.ts): the app asks the
// fake for the refund, and the fake's `charge.refunded`, signed with the run's secret, is what records it (the
// webhook is the one writer of the refunded cents). Every order here is named "E2E refund: …" and is deleted after
// each test with its events ("evt_e2eRefund…"); payment ids are invented, and never printed.

const PREFIX = 'E2E refund: '
const NAME = `${PREFIX}Invented Customer`
const EVENT_PREFIX = 'evt_e2eRefund'
/** One line of $1.10: what Stripe took. */
const TOOK = 110

test.beforeEach(async () => {
  await fakeStripe.reset()
})
test.afterEach(async () => {
  await fakeStripe.reset()
  await deleteOrdersNamed(PREFIX)
  await database()`delete from stripe_events where left(id, length(${EVENT_PREFIX})) = ${EVENT_PREFIX}`
})

/** An order of one $1.10 line that Stripe paid in full today, and the fake holding that payment (a card's, unless told), its refund events held. */
async function paidByStripe(baseURL: string | undefined, method: PaidWith = 'card') {
  const order = await makeOrder(NAME)
  const intent = `pi_e2eRefund${unique()}`
  const today = todayInStudio()
  const sql = database()
  await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${order.id}, 0, ${`${PREFIX}Sample`}, 1, ${TOOK})`
  await sql`update orders set paid_day = ${today}, paid_via = 'stripe', due_day = ${today}, stripe_paid_cents = ${TOOK}, stripe_paid_at = now(), stripe_payment_intent_id = ${intent} where id = ${order.id}`
  await fakeStripe.payment({ intent, amount: TOOK, orderId: order.id, method })
  await fakeStripe.sendsExpired(baseURL, 'held', EVENT_PREFIX)
  return { ...order, intent }
}

/** What the order holds of its money, and whether anything else of it moved. */
const stored = async (id: string) => {
  const [row] = await database()`select refunded_cents as refunded, paid_day is not null as paid, paid_via as via, cancelled_at is not null as cancelled, step from orders where id = ${id}`
  return { refunded: row.refunded === null ? null : Number(row.refunded), paid: row.paid as boolean, via: row.via as string, cancelled: row.cancelled as boolean, step: row.step as string }
}
/** The refunds the fake made, with nothing of a payment's id but whether it is this order's. */
const made = async (order: { id: string; intent: string }) => (await fakeStripe.refunds()).map((one) => ({ amount: one.amount, own: one.intent === order.intent && one.orderId === order.id, key: one.key }))
const title = (number: number, amount: string) => `Refund ${amount} on order ${orderNumber(number)}?`
const receipt = (page: Page) => card(page, 'Receipt')

test('from the order\'s page: a part, then the rest, each shown once Stripe\'s event records it; nothing else of the order moves', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const order = await paidByStripe(baseURL)
  const before = await stored(order.id)
  await page.goto(`/orders/${order.id}`)

  // the payment's state, at the top of the card: the list's mark and one plain line
  const state = receipt(page).getByRole('group', { name: 'Payment', exact: true })
  await expect(state).toHaveText('PaidPaid by Stripe today.')
  await receipt(page).getByRole('button', { name: 'Refund', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: title(order.number, '$1.10') })
  // (the dialog's title follows the amount, so the field is found in whichever dialog is open)
  const amount = page.getByRole('dialog').getByLabel('Amount')
  await expect(amount).toHaveValue('$1.10')
  await expect(dialog.getByText(REFUND_UNDONE)).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()

  // more than is left, and nothing: refused in the field, and the button cannot be pressed
  await amount.fill('1.11')
  const refused = page.getByRole('dialog', { name: `Refund order ${orderNumber(order.number)}?` })
  await expect(refused.getByText('Only $1.10 is left to refund.')).toBeVisible()
  await expect(refused.getByRole('button', { name: 'Refund', exact: true })).toBeDisabled()
  await amount.fill('0')
  await expect(refused.getByText('Type an amount to refund.')).toBeVisible()
  await expect(refused.getByRole('button', { name: 'Refund', exact: true })).toBeDisabled()
  // Enter in the amount refunds nothing
  await amount.fill('0.60')
  await amount.press('Enter')
  expect(await made(order)).toEqual([])

  // a part
  await page.getByRole('dialog', { name: title(order.number, '$0.60') }).getByRole('button', { name: 'Refund $0.60' }).click()
  await expect(receipt(page).getByText('Refund of $0.60 sent. It shows here once Stripe confirms it.')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(receipt(page).getByRole('button', { name: 'Refund', exact: true })).toHaveCount(0)
  const first = await made(order)
  expect(first.map(({ amount: cents, own }) => ({ cents, own }))).toEqual([{ cents: 60, own: true }])
  expect(first[0].key === refundKey({ paymentIntentId: order.intent, refundedCents: 0, amountCents: 60 })).toBe(true)
  // admin wrote nothing: the webhook is the one writer
  expect(await stored(order.id)).toEqual(before)

  // Stripe's event records it, and the open page shows it by itself
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  expect(await stored(order.id)).toEqual({ ...before, refunded: 60 })
  await expect(state).toHaveText('Part refundedPaid by Stripe today. Refunded $0.60 of $1.10.', { timeout: 15_000 })
  await expect(receipt(page).getByText(/^Refund of /)).toHaveCount(0)

  // the rest: the dialog is filled with what is left, and it is a second refund at Stripe, under another key
  await receipt(page).getByRole('button', { name: 'Refund', exact: true }).click()
  const rest = page.getByRole('dialog', { name: title(order.number, '$0.50') })
  await expect(rest.getByLabel('Amount')).toHaveValue('$0.50')
  await rest.getByRole('button', { name: 'Refund $0.50' }).click()
  await expect(receipt(page).getByText('Refund of $0.50 sent. It shows here once Stripe confirms it.')).toBeVisible()
  const both = await made(order)
  expect(both.map(({ amount: cents, own }) => ({ cents, own }))).toEqual([{ cents: 60, own: true }, { cents: 50, own: true }])
  expect(both[0].key === both[1].key).toBe(false)
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  await expect(state).toHaveText('RefundedPaid by Stripe today. Refunded $1.10 today.', { timeout: 15_000 })
  // the page's header says so too, with the same mark
  await expect(page.locator('header', { has: page.getByRole('heading', { level: 1 }) }).getByText('Refunded', { exact: true })).toBeVisible()
  await expect(receipt(page).getByRole('button', { name: 'Refund', exact: true })).toHaveCount(0)

  // a refund cancels nothing: the order is still paid, at its step, not cancelled
  expect(await stored(order.id)).toEqual({ ...before, refunded: TOOK })
  expect(errors).toEqual([])
})

test('from the Orders list, a payment made with Link, all of it: the money pill offers Refund..., and the row says Refunded once Stripe\'s event records it', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const order = await paidByStripe(baseURL, 'link')
  await page.goto('/orders')
  const pill = paymentPill(page, order.number)
  await expect(pill).toHaveText(/: Paid$/)

  await pickFrom(page, pill, 'Refund...')
  const dialog = page.getByRole('dialog', { name: title(order.number, '$1.10') })
  await expect(dialog.getByLabel('Amount')).toHaveValue('$1.10')
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await dialog.getByRole('button', { name: 'Refund $1.10' }).click()
  await expect(page.getByText('Refund of $1.10 sent. It shows here once Stripe confirms it.').first()).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect((await made(order)).map(({ amount: cents, own }) => ({ cents, own }))).toEqual([{ cents: TOOK, own: true }])
  // sent and not yet recorded: the tag still says Paid and offers no second refund
  await pill.click()
  await expect(page.getByRole('menuitemradio')).toHaveCount(0)
  await page.keyboard.press('Escape')
  expect((await stored(order.id)).refunded).toBeNull()

  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  await expect(pill).toHaveText(/: Refunded$/, { timeout: 15_000 })
  expect(await stored(order.id)).toMatchObject({ refunded: TOOK, paid: true, via: 'stripe', cancelled: false })
  expect(errors).toEqual([])
})

test('a refusal of Stripe\'s is said in plain words with nothing changed; a repeat is one refund; nobody without Orders refunds', async ({ page, context, browser, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const order = await paidByStripe(baseURL)
  const before = await stored(order.id)
  const at = `/orders/${order.id}`
  await page.goto(at)

  // a dispute is open: said in the dialog, which stays; nothing refunded, nothing written
  await fakeStripe.answer({ refund: 'disputed' })
  await receipt(page).getByRole('button', { name: 'Refund', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: title(order.number, '$1.10') })
  await dialog.getByRole('button', { name: 'Refund $1.10' }).click()
  await expect(dialog.getByText(REFUND_REFUSED.disputed)).toBeVisible()
  expect(await made(order)).toEqual([])
  expect(await stored(order.id)).toEqual(before)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(receipt(page).getByRole('button', { name: 'Refund', exact: true })).toBeVisible()
  await expect(receipt(page).getByText(/^Refund of /)).toHaveCount(0)
  // the restricted key lacks the permission: its own words
  await fakeStripe.answer({ refund: 'permission' })
  expect(await callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: TOOK })).toContain(REFUND_REFUSED.permission)
  expect(await made(order)).toEqual([])
  await fakeStripe.answer({ refund: 'ok' })

  // the browser is not trusted with the amount: more than the server reads as left is refused, in the field's name
  const over = await callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: TOOK + 1 })
  expect(over).toContain('"ok":false')
  expect(over).toContain('Only $1.10 is left to refund.')
  expect(await callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: 0 })).toContain('Type an amount to refund.')
  expect(await callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: -5 })).toContain('"ok":false')
  expect(await made(order)).toEqual([])

  // somebody without Orders cannot refund
  const other = await browser.newContext({ baseURL })
  await other.addCookies([await sessionCookie(creator, baseURL)])
  const outsider = await other.newPage()
  expect(await callAction(outsider, baseURL, '/', 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: TOOK })).toContain('"ok":false')
  await other.close()
  expect(await made(order)).toEqual([])

  // the same refund asked for twice (a double press, a retry) before Stripe's event came: one refund at Stripe
  expect(await callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: 40 })).toContain('"ok":true')
  expect(await callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: 40 })).toContain('"ok":true')
  expect((await made(order)).map(({ amount: cents, own }) => ({ cents, own }))).toEqual([{ cents: 40, own: true }])
  expect(await stored(order.id)).toEqual(before)
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  expect(await stored(order.id)).toEqual({ ...before, refunded: 40 })
  // recorded, the same amount again is a second refund
  expect(await callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: 40 })).toContain('"ok":true')
  expect((await made(order)).map(({ amount: cents }) => cents)).toEqual([40, 40])
  // and more than is now left is refused
  expect(await callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: 71 })).toContain('Only $0.70 is left to refund.')
})
