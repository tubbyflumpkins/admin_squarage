import { expect, test } from '@playwright/test'
import { addDays, todayInStudio } from '@/kit/days'
import { addLine, orderWrite, payOrder } from '@/orders/statements'
import { PAY_TOKEN } from '@/payments/payment'
import { linkProblem } from '@/payments/rules'
import { clearPayToken, sessionGuard, setPayToken } from '@/payments/statements'
import { e2eDatabase as database } from './database'
import { fakeStripe } from './fakeStripe'
import { PREFIX, addTwoLines, card, errorsOf, makeOrder, ownRows, send } from './orders'
import { sessionCookie } from './session'
import { admin } from './users'

// The payment link and the order's open Stripe session, on the tests' database. The writes are proved here as the
// statements the actions send (the transactions themselves, as orders.spec.ts proves the order writes), and the
// card as the run's server shows it: payments on, with an invented test key and the fake Stripe
// (scripts/e2eEnv.ts). The not-connected card is PayLinkCard.test.tsx's. Tokens and session ids below are invented.
ownRows()

const TOKEN_A = 'e2eInventedPayTokenAAA'
const TOKEN_B = 'e2eInventedPayTokenBBB'
const TOKEN_C = 'e2eInventedPayTokenCCC'
const SESSION = 'cs_test_e2eInventedOpenSession'

/** The link's transaction as the actions send it: the lock, the guard for no open session, the write, the reconcile. */
const linkWrite = (orderId: string, token: string, replace: boolean, tax = false) =>
  orderWrite(orderId, setPayToken(orderId, token, { replace, tax }), null, sessionGuard(orderId, null))
const stored = async (orderId: string) =>
  (await database()`select pay_token, stripe_session_id, updated_at from orders where id = ${orderId}`)[0] as { pay_token: string | null; stripe_session_id: string | null; updated_at: Date }
const orderOfToken = async (token: string) => (await database()`select id from orders where pay_token = ${token}`).map((row) => row.id)

test('the invented tokens are the shape of real ones', () => {
  for (const token of [TOKEN_A, TOKEN_B, TOKEN_C]) expect(token).toMatch(PAY_TOKEN)
})

test('two Get payment link at once leave one token: the write takes only an order with none', async () => {
  const order = await makeOrder(`${PREFIX}Link twice`)
  await addTwoLines(order.id)
  const answers = await Promise.all([send(linkWrite(order.id, TOKEN_A, false)), send(linkWrite(order.id, TOKEN_B, false))])
  // The write is the fourth statement: after the lock and the guard's two
  const took = answers.map((answer) => (answer[3] as unknown[]).length)
  expect(took.sort()).toEqual([0, 1])
  const token = (await stored(order.id)).pay_token
  expect([TOKEN_A, TOKEN_B]).toContain(token)
  expect(await orderOfToken(token === TOKEN_A ? TOKEN_B : TOKEN_A)).toEqual([])
})

test('New link puts a different token in place: the old one finds nothing; Turn off link leaves none', async () => {
  const order = await makeOrder(`${PREFIX}Link replaced`)
  await addTwoLines(order.id)
  await send(linkWrite(order.id, TOKEN_A, false))
  expect(await orderOfToken(TOKEN_A)).toEqual([order.id])
  await send(linkWrite(order.id, TOKEN_C, true))
  expect(await orderOfToken(TOKEN_A)).toEqual([])
  expect(await orderOfToken(TOKEN_C)).toEqual([order.id])
  await send(orderWrite(order.id, clearPayToken(order.id), null, sessionGuard(order.id, null)))
  expect(await orderOfToken(TOKEN_C)).toEqual([])
  expect((await stored(order.id)).pay_token).toBeNull()
})

test('the link\'s write holds linkProblem in SQL, with Stripe Tax off and on: a paid, cancelled, empty, 49-cent or too large order, or one past 100 Stripe lines, or one where Stripe holds a stray payment, or one that holds a discount, takes no token', async () => {
  const today = todayInStudio()
  const shapes: { name: string; make: (orderId: string) => Promise<void> }[] = [
    { name: 'open', make: async (id) => void (await addTwoLines(id)) },
    { name: 'empty', make: async () => {} },
    { name: '49 cents', make: async (id) => void (await send(orderWrite(id, addLine({ id: crypto.randomUUID(), orderId: id, title: `${PREFIX}Pin`, unitCents: 49 }), null))) },
    { name: '50 cents', make: async (id) => void (await send(orderWrite(id, addLine({ id: crypto.randomUUID(), orderId: id, title: `${PREFIX}Pin`, unitCents: 50 }), null))) },
    {
      name: 'paid',
      make: async (id) => {
        await addTwoLines(id)
        await send(orderWrite(id, payOrder({ id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))
      },
    },
    {
      name: 'cancelled',
      make: async (id) => {
        await addTwoLines(id)
        await database()`update orders set cancelled_at = now() where id = ${id}`
      },
    },
    {
      name: 'clearing',
      make: async (id) => {
        await addTwoLines(id)
        await database()`update orders set payment_pending_at = now() where id = ${id}`
      },
    },
    {
      name: 'a stray Stripe payment held',
      make: async (id) => {
        await addTwoLines(id)
        await database()`update orders set stripe_payment_intent_id = ${`pi_e2eInventedStray${crypto.randomUUID().slice(0, 8)}`}, stripe_paid_cents = 125000, stripe_paid_at = now() where id = ${id}`
      },
    },
    {
      name: 'a stray Stripe payment part refunded',
      make: async (id) => {
        await addTwoLines(id)
        await database()`update orders set stripe_payment_intent_id = ${`pi_e2eInventedStray${crypto.randomUUID().slice(0, 8)}`}, stripe_paid_cents = 125000, stripe_paid_at = now(), refunded_cents = 25000 where id = ${id}`
      },
    },
    {
      name: 'a stray Stripe payment refunded in full',
      make: async (id) => {
        await addTwoLines(id)
        await database()`update orders set stripe_payment_intent_id = ${`pi_e2eInventedStray${crypto.randomUUID().slice(0, 8)}`}, stripe_paid_cents = 125000, stripe_paid_at = now(), refunded_cents = 125000 where id = ${id}`
      },
    },
    {
      // An order the website took with a code, not paid any more (its payment refunded in full and marked not paid)
      name: 'a discount held',
      make: async (id) => {
        await addTwoLines(id)
        await database()`update orders set discount_cents = 500 where id = ${id}`
      },
    },
    { name: '$999,999.99', make: async (id) => void (await send(orderWrite(id, addLine({ id: crypto.randomUUID(), orderId: id, title: `${PREFIX}Big`, unitCents: 99_999_999 }), null))) },
    { name: 'a cent past $999,999.99', make: async (id) => void (await send(orderWrite(id, addLine({ id: crypto.randomUUID(), orderId: id, title: `${PREFIX}Big`, unitCents: 100_000_000 }), null))) },
    {
      name: '100 lines and a typed tax',
      make: async (id) => {
        await database()`insert into order_items (id, order_id, position, title, unit_cents)
          select gen_random_uuid()::text, ${id}, n, ${`${PREFIX}Leg`}, 100 from generate_series(0, 99) as n`
        await database()`update orders set tax_cents = 500 where id = ${id}`
      },
    },
    // A pickup's typed amount is a line of the session while Stripe works the tax out (pickupChargeIsLine)
    ...[99, 100].map((count) => ({
      name: `${count} lines, a pickup at a typed amount`,
      make: async (id: string) => {
        await database()`insert into order_items (id, order_id, position, title, unit_cents)
          select gen_random_uuid()::text, ${id}, n, ${`${PREFIX}Leg`}, 100 from generate_series(0, ${count - 1}) as n`
        await database()`update orders set delivery = 'pickup', shipping_cents = 2500 where id = ${id}`
      },
    })),
  ]
  const verdicts: string[] = []
  for (const shape of shapes) {
    const order = await makeOrder(`${PREFIX}Link rule, ${shape.name}`)
    await shape.make(order.id)
    // What linkProblem says of the order as stored
    const [row] = await database()`select paid_day::text as paid, cancelled_at is not null as cancelled, payment_pending_at as pending, stripe_paid_cents, refunded_cents, delivery, shipping_cents, tax_cents, discount_cents from orders where id = ${order.id}`
    const items = await database()`select quantity, unit_cents from order_items where order_id = ${order.id}`
    const stored = {
      paidDay: row.paid,
      cancelled: row.cancelled,
      paymentPendingAt: row.pending,
      stripePaidCents: row.stripe_paid_cents,
      refundedCents: row.refunded_cents,
      delivery: row.delivery,
      shippingCents: row.shipping_cents,
      taxCents: row.tax_cents,
      discountCents: row.discount_cents,
      items: items.map((item) => ({ quantity: item.quantity, unitCents: item.unit_cents })),
    }
    // With the Stripe Tax switch off and on: on, the typed tax is no Stripe line of its own
    for (const tax of [false, true]) {
      const problem = linkProblem(stored, { tax })
      const token = `e2eInventedRule${tax ? 't' : 'f'}${String(shapes.indexOf(shape)).padStart(6, '0')}`
      const answers = await send(linkWrite(order.id, token, true, tax))
      const took = (answers[3] as unknown[]).length === 1
      expect(took, `${shape.name}, tax ${tax ? 'on' : 'off'}: ${problem ?? 'may have a link'}`).toBe(problem === null)
      verdicts.push(`${shape.name}, tax ${tax ? 'on' : 'off'}: ${took}`)
    }
  }
  // The switch decides one shape: 100 lines and a typed tax are 101 Stripe lines with it off, 100 with it on
  expect(verdicts).toContain('100 lines and a typed tax, tax off: false')
  expect(verdicts).toContain('100 lines and a typed tax, tax on: true')
  // And the other way for a pickup's typed amount: a line with the switch on, the session's option with it off
  expect(verdicts).toContain('99 lines, a pickup at a typed amount, tax on: true')
  expect(verdicts).toContain('100 lines, a pickup at a typed amount, tax on: false')
  expect(verdicts).toContain('100 lines, a pickup at a typed amount, tax off: true')
  // A discount decides too: the same lines with none take a token (the shape `open`)
  for (const tax of ['off', 'on']) {
    expect(verdicts).toContain(`open, tax ${tax}: true`)
    expect(verdicts).toContain(`a discount held, tax ${tax}: false`)
  }
  // Stripe holding a stray payment decides too: held or part refunded, no link; refunded in full, a link
  for (const tax of ['off', 'on']) {
    expect(verdicts).toContain(`a stray Stripe payment held, tax ${tax}: false`)
    expect(verdicts).toContain(`a stray Stripe payment part refunded, tax ${tax}: false`)
    expect(verdicts).toContain(`a stray Stripe payment refunded in full, tax ${tax}: true`)
  }
})

test('a guarded write whose closed session is no longer the stored one writes nothing; the right one clears it and marks the order changed', async () => {
  const order = await makeOrder(`${PREFIX}Session guard`)
  await addTwoLines(order.id)
  await database()`update orders set stripe_session_id = ${SESSION}, updated_at = now() - interval '1 hour' where id = ${order.id}`
  const before = await stored(order.id)
  const add = () => addLine({ id: crypto.randomUUID(), orderId: order.id, title: `${PREFIX}Green`, unitCents: 6_050 })
  const lineCount = async () => Number((await database()`select count(*)::int as n from order_items where order_id = ${order.id}`)[0].n)

  // Closed none, but one is stored (a customer pressed Pay in between): the whole transaction fails
  // with division by zero, the code sendGuarded (src/payments/close.ts) knows it by
  await expect(send(orderWrite(order.id, add(), null, sessionGuard(order.id, null)))).rejects.toMatchObject({ code: '22012' })
  expect(await lineCount()).toBe(2)
  expect(await stored(order.id)).toEqual(before)

  // Closed the stored one: the write lands, the session is forgotten, and updated_at moves
  await send(orderWrite(order.id, add(), null, sessionGuard(order.id, SESSION)))
  expect(await lineCount()).toBe(3)
  const after = await stored(order.id)
  expect(after.stripe_session_id).toBeNull()
  expect(after.updated_at.getTime()).toBeGreaterThan(before.updated_at.getTime())
})

test('with Stripe connected the card offers Get payment link; the link it makes is the stored token, and Turn off link clears it', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await fakeStripe.reset()
  const errors = errorsOf(page)
  const order = await makeOrder(`${PREFIX}With Stripe`)
  await addTwoLines(order.id)
  await page.goto(`/orders/${order.id}`)
  const link = card(page, 'Receipt').getByRole('group', { name: 'Payment link' })
  await expect(link.getByText('Payments are not connected yet.')).toHaveCount(0)
  // The run's key is a test key: the card says no real money is taken
  await expect(link.getByText('Test mode. No real money is taken.')).toBeVisible()
  await link.getByRole('button', { name: 'Get payment link' }).click()
  const field = link.getByRole('textbox')
  await expect(field).toHaveValue(/\/pay\/[A-Za-z0-9_-]{22}$/)
  // The address shown is the stored token's, on this site (compared, never printed)
  const shown = new URL(await field.inputValue())
  const token = (await stored(order.id)).pay_token
  expect(shown.origin).toBe(baseURL)
  expect(shown.pathname === `/pay/${token}`, 'the shown link is the stored one').toBe(true)
  // A new link with no open session asks Stripe nothing
  expect(await fakeStripe.calls()).toEqual([])

  await link.getByRole('button', { name: 'Turn off link' }).click()
  await link.getByRole('button', { name: 'Turn it off?' }).click()
  await expect(link.getByRole('button', { name: 'Get payment link' })).toBeVisible()
  await expect.poll(async () => (await stored(order.id)).pay_token).toBeNull()
  expect(errors).toEqual([])
})
