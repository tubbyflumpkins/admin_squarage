import { expect, test, type Page } from '@playwright/test'
import { todayInStudio } from '@/kit/days'
import { orderNumber } from '@/orders/order'
import { REFUND_CHANGED, REFUND_HELD, REFUND_REFUSED, refundKey, refundUndone } from '@/payments/refund'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import type { PaidWith } from '../../scripts/fakeStripe'
import { fakeStripe } from './fakeStripe'
import { callAction, card, errorsOf, makeOrder, paymentPill, pickFrom } from './orders'
import { sessionCookie } from './session'
import { unique } from './stripeEvents'
import { admin, creator } from './users'

// Refund, on an order Stripe holds money of, with Stripe stood in by the run's fake (scripts/fakeStripe.ts): the app asks the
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

/**
 * An order of one $1.10 line that Stripe took $1.10 for today, and the fake holding that payment (a card's, unless
 * told), its refund events held. Paid by Stripe unless told `cash`: then the order was marked paid by hand and
 * Stripe's payment is a stray one (that customer paid twice).
 */
async function paidByStripe(baseURL: string | undefined, method: PaidWith = 'card', via: 'stripe' | 'cash' = 'stripe') {
  const order = await makeOrder(NAME)
  const intent = `pi_e2eRefund${unique()}`
  const today = todayInStudio()
  const sql = database()
  await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${order.id}, 0, ${`${PREFIX}Sample`}, 1, ${TOOK})`
  await sql`update orders set paid_day = ${today}, paid_via = ${via}, due_day = ${today}, stripe_paid_cents = ${TOOK}, stripe_paid_at = now(), stripe_payment_intent_id = ${intent} where id = ${order.id}`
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
/** refundOrder, called as a crafted request: the amount, and what the asking page is said to have shown as left. Its answer with its data, which holds the test's own cents and nothing else. */
const ask = (page: Page, baseURL: string | undefined, at: string, id: string, amountCents: number, leftCents: number) =>
  callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id, amountCents, leftCents }, { data: true })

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
  await expect(dialog.getByText(refundUndone(false))).toBeVisible()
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
  // text that is no amount, typed over an amount that was one: the button names no amount and cannot be pressed
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Refund $0.60' })).toBeEnabled()
  await amount.fill('0,60')
  await expect(refused.getByText('That is not an amount.')).toBeVisible()
  await expect(refused.getByRole('button', { name: 'Refund', exact: true })).toBeDisabled()
  await expect(page.getByRole('dialog').getByRole('button', { name: /^Refund \$/ })).toHaveCount(0)
  await amount.fill('0.60')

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
  expect(await ask(page, baseURL, at, order.id, TOOK, TOOK)).toContain(REFUND_REFUSED.permission)
  expect(await made(order)).toEqual([])
  await fakeStripe.answer({ refund: 'ok' })

  // the browser is not trusted with the amount: more than the server reads as left is refused, in the field's name
  const over = await ask(page, baseURL, at, order.id, TOOK + 1, TOOK)
  expect(over).toContain('"ok":false')
  expect(over).toContain('Only $1.10 is left to refund.')
  expect(await ask(page, baseURL, at, order.id, 0, TOOK)).toContain('Type an amount to refund.')
  expect(await ask(page, baseURL, at, order.id, -5, TOOK)).toContain('"ok":false')
  // nor with what is left: a call that says another amount was shown than the order holds is refused whole
  expect(await ask(page, baseURL, at, order.id, 40, TOOK + 1000)).toContain(REFUND_CHANGED)
  expect(await callAction(page, baseURL, at, 'payments/actions.ts', 'refundOrder', { id: order.id, amountCents: 40 })).toContain('"ok":false')
  expect(await made(order)).toEqual([])

  // somebody without Orders cannot refund
  const other = await browser.newContext({ baseURL })
  await other.addCookies([await sessionCookie(creator, baseURL)])
  const outsider = await other.newPage()
  expect(await ask(outsider, baseURL, '/', order.id, TOOK, TOOK)).toContain('"ok":false')
  await other.close()
  expect(await made(order)).toEqual([])

  // the same refund asked for twice (a double press, a retry) before Stripe's event came: one refund at Stripe,
  // and the repeat is told Stripe already has it
  const once = await ask(page, baseURL, at, order.id, 40, TOOK)
  expect(once).toContain('"ok":true')
  expect(once).toContain('"how":"sent"')
  expect(await ask(page, baseURL, at, order.id, 40, TOOK)).toContain('"how":"already"')
  expect((await made(order)).map(({ amount: cents, own }) => ({ cents, own }))).toEqual([{ cents: 40, own: true }])
  expect(await stored(order.id)).toEqual(before)
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  expect(await stored(order.id)).toEqual({ ...before, refunded: 40 })

  // Recorded, the same press again from a page that never saw it would be a second real refund: it is refused.
  // This page was drawn before any of it and still shows $1.10 left
  await expect(receipt(page).getByRole('group', { name: 'Payment', exact: true })).toHaveText('PaidPaid by Stripe today.')
  expect(await ask(page, baseURL, at, order.id, 40, TOOK)).toContain(REFUND_CHANGED)
  await receipt(page).getByRole('button', { name: 'Refund', exact: true }).click()
  await page.getByRole('dialog').getByLabel('Amount').fill('0.40')
  await page.getByRole('dialog').getByRole('button', { name: 'Refund $0.40' }).click()
  // the dialog closes, the card says why, and it has read the order afresh
  await expect(receipt(page).getByRole('alert')).toHaveText(REFUND_CHANGED)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(receipt(page).getByRole('group', { name: 'Payment', exact: true })).toHaveText('Part refundedPaid by Stripe today. Refunded $0.40 of $1.10.')
  expect((await made(order)).map(({ amount: cents }) => cents)).toEqual([40])
  // asked again from what the order holds now, the same amount is a second refund of its own
  await receipt(page).getByRole('button', { name: 'Refund', exact: true }).click()
  await expect(receipt(page).getByRole('alert')).toHaveCount(0)
  const again = page.getByRole('dialog', { name: title(order.number, '$0.70') })
  await expect(again.getByLabel('Amount')).toHaveValue('$0.70')
  await again.getByRole('button', { name: 'Cancel' }).click()
  expect(await ask(page, baseURL, at, order.id, 40, 70)).toContain('"how":"sent"')
  expect((await made(order)).map(({ amount: cents }) => cents)).toEqual([40, 40])
  // and more than is now left is refused
  expect(await ask(page, baseURL, at, order.id, 71, 70)).toContain('Only $0.70 is left to refund.')
})

test('a stray payment (the order was paid in cash and Stripe took money too): Refund is on the red line and in the list, names Stripe\'s payment, and leaves the order paid in cash', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const order = await paidByStripe(baseURL, 'card', 'cash')
  const before = await stored(order.id)
  expect(before).toMatchObject({ paid: true, via: 'cash' })
  const strayTitle = (amount: string) => `Refund ${amount} of the Stripe payment on order ${orderNumber(order.number)}?`

  // the list: the tag says Paid, and its one other choice names Stripe's payment
  await page.goto('/orders')
  await paymentPill(page, order.number).click()
  await expect(page.getByRole('menuitemradio')).toHaveText(['Paid', 'Refund Stripe payment...'])
  await page.getByRole('menuitemradio', { name: 'Refund Stripe payment...', exact: true }).click()
  const fromList = page.getByRole('dialog', { name: strayTitle('$1.10') })
  await expect(fromList.getByText(refundUndone(true))).toBeVisible()
  await fromList.getByRole('button', { name: 'Cancel' }).click()
  expect(await made(order)).toEqual([])

  // the order's page: paid in cash, Stripe's money in red, and the one Refund on that line
  await page.goto(`/orders/${order.id}`)
  const state = receipt(page).getByRole('group', { name: 'Payment', exact: true })
  await expect(state).toHaveText('PaidPaid in cash today.')
  const line = receipt(page).getByRole('group', { name: 'Stripe payment', exact: true })
  await expect(line).toContainText('Stripe took $1.10 today. It is still to refund.')
  await expect(receipt(page).getByRole('button', { name: 'Refund', exact: true })).toHaveCount(1)
  await line.getByRole('button', { name: 'Refund', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: strayTitle('$1.10') })
  await expect(dialog.getByText(refundUndone(true))).toBeVisible()
  await dialog.getByRole('button', { name: 'Refund $1.10' }).click()
  await expect(receipt(page).getByText('Refund of $1.10 sent. It shows here once Stripe confirms it.')).toBeVisible()
  await expect(receipt(page).getByRole('button', { name: 'Refund', exact: true })).toHaveCount(0)
  expect((await made(order)).map(({ amount: cents, own }) => ({ cents, own }))).toEqual([{ cents: TOOK, own: true }])

  // Stripe's event records it: the red line goes, and the order is as it was, paid in cash
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  await expect(line).toHaveCount(0, { timeout: 15_000 })
  await expect(receipt(page).getByText(/^Refund of /)).toHaveCount(0)
  await expect(state).toHaveText('PaidPaid in cash today.')
  expect(await stored(order.id)).toEqual({ ...before, refunded: TOOK })
  expect(errors).toEqual([])
})

test('Stripe holds the refund for approval (an agent-tagged key): the card says so calmly and where to approve it; pressed again, still one request; approved in Stripe, the order reads Refunded', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const order = await paidByStripe(baseURL)
  const before = await stored(order.id)
  await fakeStripe.answer({ refund: 'approval' })
  await page.goto(`/orders/${order.id}`)
  const state = receipt(page).getByRole('group', { name: 'Payment', exact: true })

  await receipt(page).getByRole('button', { name: 'Refund', exact: true }).click()
  await page.getByRole('dialog', { name: title(order.number, '$1.10') }).getByRole('button', { name: 'Refund $1.10' }).click()
  // not an error: the dialog closes, and the card says it in its quiet words, never the missing-permission ones
  await expect(receipt(page).getByText(REFUND_HELD)).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(receipt(page).getByRole('alert')).toHaveCount(0)
  await expect(page.getByText(REFUND_REFUSED.permission)).toHaveCount(0)
  await expect(receipt(page).getByRole('button', { name: 'Refund', exact: true })).toHaveCount(0)
  // no refund yet: one request waits at Stripe, and the order is as it was
  expect(await made(order)).toEqual([])
  expect((await fakeStripe.approvals()).map(({ amount: cents, intent }) => ({ cents, own: intent === order.intent }))).toEqual([{ cents: TOOK, own: true }])
  expect(await stored(order.id)).toEqual(before)
  await expect(state).toHaveText('PaidPaid by Stripe today.')

  // nothing is stored for it: after a reload Refund is offered again, and pressing it says the same and files nothing new
  await page.reload()
  await expect(receipt(page).getByText(REFUND_HELD)).toHaveCount(0)
  await receipt(page).getByRole('button', { name: 'Refund', exact: true }).click()
  await page.getByRole('dialog', { name: title(order.number, '$1.10') }).getByRole('button', { name: 'Refund $1.10' }).click()
  await expect(receipt(page).getByText(REFUND_HELD)).toBeVisible()
  expect((await fakeStripe.approvals()).length).toBe(1)
  expect(await made(order)).toEqual([])

  // a reviewer approves it in Stripe: Stripe makes the refund first asked for, and its event records it
  await fakeStripe.approve()
  const refunded = await made(order)
  expect(refunded.map(({ amount: cents, own }) => ({ cents, own }))).toEqual([{ cents: TOOK, own: true }])
  expect(refunded[0].key === refundKey({ paymentIntentId: order.intent, refundedCents: 0, amountCents: TOOK })).toBe(true)
  expect((await fakeStripe.deliverHeld()).map((event) => event.status)).toEqual([200])
  await expect(state).toHaveText('RefundedPaid by Stripe today. Refunded $1.10 today.', { timeout: 15_000 })
  await expect(receipt(page).getByText(REFUND_HELD)).toHaveCount(0)
  expect(await stored(order.id)).toEqual({ ...before, refunded: TOOK })
  expect(errors).toEqual([])
})
