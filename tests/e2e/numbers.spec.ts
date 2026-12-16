import { expect, test, type Page } from '@playwright/test'
import { formatMonth, todayInStudio } from '@/kit/days'
import { e2eDatabase as database } from './database'
import { PREFIX, callAction, card, cents, errorsOf, makeOrder, ownRows, paidOf, readNumbers } from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Numbers and Home's Sales this month. The tests' database holds other rows, so each figure is read before and
// after and only the difference is checked. The order is "E2E orders: …", cleaned up by ./orders.
ownRows()

const AMOUNT = 123_400 // $1,234

/** Home's Sales this month: the month's revenue and its note, the orders. */
async function readHome(page: Page) {
  await page.goto('/')
  const sales = card(page, 'Sales this month')
  await expect(sales.getByRole('link', { name: 'Sales this month', exact: true })).toHaveAttribute('href', '/orders/numbers')
  const value = sales.getByText(formatMonth(todayInStudio()), { exact: true }).locator('xpath=following-sibling::span')
  return { revenue: cents(await value.nth(0).textContent()), note: await value.nth(1).textContent() }
}

const ordersIn = (note: string | null) => Number(/^(\d+) orders?$/.exec(note ?? '')?.[1] ?? NaN)

test('an order paid today for $1,234 raises this year’s Revenue, this month’s bar and Home’s card by exactly that; cancelled, it comes back out', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const today = todayInStudio()
  const order = await makeOrder(`${PREFIX}Numbers Nora`)
  const act = (name: string, input: unknown) => callAction(page, baseURL, `/orders/${order.id}`, 'orders/actions.ts', name, input)
  expect(await act('addOrderItem', { orderId: order.id, title: `${PREFIX}Chuck`, unitCents: AMOUNT })).toContain('"ok":true')

  // Not paid yet, it counts nowhere
  const before = await readNumbers(page)
  const homeBefore = await readHome(page)

  expect(await act('markOrderPaid', { id: order.id, paidDay: today, paidVia: 'cash' })).toContain('"ok":true')
  expect((await paidOf(order.id)).paid).toBe(today)
  const paid = await readNumbers(page)
  expect(paid.revenue - before.revenue).toBe(AMOUNT)
  expect(paid.bar - before.bar).toBe(AMOUNT)
  expect(paid.orders - before.orders).toBe(1)
  const homePaid = await readHome(page)
  expect(homePaid.revenue - homeBefore.revenue).toBe(AMOUNT)
  expect(ordersIn(homePaid.note) - ordersIn(homeBefore.note)).toBe(1)
  // The month's bar says the same as the card
  expect(paid.bar).toBe(homePaid.revenue)

  // Cancelled, it is taken back out everywhere
  expect(await act('cancelOrder', { id: order.id })).toContain('"ok":true')
  expect(await readNumbers(page)).toEqual(before)
  expect(await readHome(page)).toEqual(homeBefore)
  expect(errors).toEqual([])
})

/** An order with one $1,234 line, straight in the tests' database, then set as `set` says. */
async function orderWritten(name: string, set: (id: string) => Promise<unknown>) {
  const order = await makeOrder(`${PREFIX}${name}`)
  await database()`insert into order_items (id, order_id, position, title, quantity, unit_cents) values (${crypto.randomUUID()}, ${order.id}, 0, ${`${PREFIX}Chuck`}, 1, ${AMOUNT})`
  await set(order.id)
  return order
}

test('a bank payment clearing and an order Stripe refunded in full add nothing to Revenue, Orders or Home’s card; a part refund adds what was kept', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const today = todayInStudio()
  const before = await readNumbers(page)
  const homeBefore = await readHome(page)

  await orderWritten('Clearing Cleo', (id) => database()`update orders set payment_pending_at = now() where id = ${id}`)
  await orderWritten('Refunded Rae', (id) => database()`update orders set paid_day = ${today}, paid_via = 'stripe', due_day = ${today},
    stripe_paid_cents = ${AMOUNT}, stripe_paid_at = now(), refunded_cents = ${AMOUNT} where id = ${id}`)
  expect(await readNumbers(page)).toEqual(before)
  expect(await readHome(page)).toEqual(homeBefore)

  // $234 of $1,234 refunded: $1,000 kept, one order
  await orderWritten('Part Pat', (id) => database()`update orders set paid_day = ${today}, paid_via = 'stripe', due_day = ${today},
    stripe_paid_cents = ${AMOUNT}, stripe_paid_at = now(), refunded_cents = 23400 where id = ${id}`)
  const after = await readNumbers(page)
  expect(after.revenue - before.revenue).toBe(100_000)
  expect(after.orders - before.orders).toBe(1)
  const homeAfter = await readHome(page)
  expect(homeAfter.revenue - homeBefore.revenue).toBe(100_000)
  expect(ordersIn(homeAfter.note) - ordersIn(homeBefore.note)).toBe(1)
  expect(errors).toEqual([])
})

test('a year in which every paid order was refunded in full is still offered, and reads $0', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  // 2001: a year the tests' database has no other order in
  await orderWritten('Refunded Rae', (id) => database()`update orders set paid_day = '2001-06-01', paid_via = 'stripe', due_day = '2001-07-01',
    stripe_paid_cents = ${AMOUNT}, stripe_paid_at = now(), refunded_cents = ${AMOUNT} where id = ${id}`)
  await page.goto('/orders/numbers?year=2001')
  await expect(page.getByRole('navigation', { name: 'Year' }).getByRole('link', { name: '2001', exact: true })).toHaveAttribute('aria-current', 'page')
  const figures = page.locator('section').first()
  const stat = (label: string) => figures.getByText(label, { exact: true }).locator('xpath=following-sibling::span[1]')
  await expect(stat('Revenue')).toHaveText('$0')
  await expect(stat('Orders')).toHaveText('0')
  await expect(stat('Average order')).toHaveText('$0')
  await expect(page.getByRole('img', { name: /^Revenue, Jun: \$0$/ })).toHaveCount(1)
  expect(errors).toEqual([])
})

test('the year in the address: one in the list is shown, anything else is the newest', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/orders/numbers')
  const years = page.getByRole('navigation', { name: 'Year' }).getByRole('link')
  const newest = (await years.first().textContent())!
  await expect(years.first()).toHaveAttribute('aria-current', 'page')
  for (const asked of ['1999', 'all', '<b>x</b>', `${newest}0`]) {
    await page.goto(`/orders/numbers?year=${encodeURIComponent(asked)}`)
    await expect(years.first()).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('figure', { name: `Revenue and expenses by month, ${newest}` })).toBeVisible()
    await expect(page.getByText('<b>x</b>')).toHaveCount(0)
  }
  // Every year offered opens on itself
  for (const year of await years.allTextContents()) {
    await page.goto(`/orders/numbers?year=${year}`)
    await expect(years.filter({ hasText: year })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('img', { name: /^Revenue, / })).toHaveCount(12)
  }
})

test("a creator's Home has no Sales this month card, and Numbers is not theirs", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(creator, baseURL)])
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 3, name: 'My to-do' })).toBeVisible()
  await expect(page.getByRole('heading', { level: 3, name: 'Sales this month' })).toHaveCount(0)
  await page.goto('/orders/numbers')
  await expect(page).toHaveURL(`${baseURL}/`)
})
