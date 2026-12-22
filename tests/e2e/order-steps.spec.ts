import { expect, test, type Page } from '@playwright/test'
import { sql as text } from 'drizzle-orm'
import { addDays, formatDay, todayInStudio } from '@/kit/days'
import { planBuildTasks } from '@/orders/buildTasks'
import { DELIVERIES, ITEM_STATES, ORDER_STEPS, orderDigits, orderLabel, orderNumber, type Delivery, type ItemState, type OrderStep } from '@/orders/order'
import { deleteOrderRows, lockOrder, orderDigitsOf, orderWrite, projectNameOf, payOrder, setStep, stepAfterShipment, stepAfterUndelivered, stepAfterUnshipment, stepFollowsLines, unpayOrder } from '@/orders/statements'
import { SHIPMENT_STATUSES } from '@/shipping/labels'
import { refundedInFull as shippingRefunded, undoDelivered } from '@/shipping/shipStatements'
import { refundedAll } from '@/orders/customer'
import { STEPS_FOR, lineStateFor, lineStateWhenPaid, stepAfterLines, stepDaysAfter, stepOf } from '@/orders/steps'
import { e2eDatabase as database } from './database'
import { PREFIX, addTwoLines, callAction, card, errorsOf, linesOf, makeOrder, ownRows, paidOf, paymentPill, pickFrom, send, statusPill, storedOrder } from './orders'
import { sessionCookie } from './session'
import { admin } from './users'

// An order's step (migration 0006): the statements that move it, held against the pure rules (src/orders/steps.ts)
// on a real database, and the two ways a person moves it (the step set by hand, a build task ticked). The rows
// are the order specs' ("E2E orders: …", cleaned up by ./orders: every order made here goes with its project and
// that project's tasks after each test).
ownRows()

const orderAct = (page: Page, baseURL: string | undefined, name: string, input: unknown) => callAction(page, baseURL, '/orders', 'orders/actions.ts', name, input)
const taskAct = (page: Page, baseURL: string | undefined, name: string, input: unknown) => callAction(page, baseURL, '/', 'tasks/actions.ts', name, input)

type Line = { fromStock: boolean; state: ItemState; task: 'open' | 'done' | null }
const DAYS_BEFORE = { in_production: '2026-12-02', built: '2026-12-03', shipped: '2026-12-04', ready_for_pickup: '2026-12-04', delivered: '2026-12-05' }

/** An order straight in the tests' database, at a step, with these lines and their build tasks. */
async function orderAt(name: string, at: { delivery: Delivery; paid: boolean; step: OrderStep | null; days?: object }, lines: Line[]) {
  const sql = database()
  const order = await makeOrder(`${PREFIX}${name}`)
  const today = todayInStudio()
  await sql`update orders set delivery = ${at.delivery}, step = ${at.step}, step_days = ${at.days ? JSON.stringify(at.days) : null}::jsonb,
    paid_day = ${at.paid ? today : null}, paid_via = ${at.paid ? 'cash' : null}, due_day = ${at.paid ? addDays(today, 30) : null} where id = ${order.id}`
  for (const [position, line] of lines.entries()) {
    const taskId = line.task ? crypto.randomUUID() : null
    if (taskId) await sql`insert into tasks (id, title, due_day, project_id, completed_at) values (${taskId}, ${`${PREFIX}old title`}, ${today}, ${order.projectId}, ${line.task === 'done' ? new Date() : null})`
    await sql`insert into order_items (id, order_id, position, title, quantity, unit_cents, from_stock, state, task_id)
      values (${crypto.randomUUID()}, ${order.id}, ${position}, ${`${PREFIX}Chuck`}, 1, 45000, ${line.fromStock}, ${line.state}, ${taskId})`
  }
  return order
}
const stepOfOrder = async (orderId: string) => {
  const [row] = await database()`select step, step_days, delivery from orders where id = ${orderId}`
  return { step: row.step as string | null, days: (row.step_days ?? null) as Record<string, string> | null, delivery: row.delivery as Delivery }
}

test('set by hand, an order ends as the rules say: every delivery, from every step to every step, paid or not, on a real database', async () => {
  test.setTimeout(600_000)
  const today = todayInStudio()
  for (const delivery of DELIVERIES) {
    for (const from of [null, ...STEPS_FOR[delivery]]) {
      for (const to of ORDER_STEPS) {
        for (const paid of [true, false]) {
          const what = `${delivery} ${from} to ${to}, ${paid ? 'paid' : 'unpaid'}`
          const lines: Line[] = [
            { fromStock: false, state: 'to_build', task: paid ? 'open' : null },
            { fromStock: false, state: 'ready', task: paid ? 'done' : null },
            { fromStock: true, state: 'ready', task: null },
            { fromStock: false, state: 'delivered', task: null },
          ]
          const order = await orderAt(`Step by hand ${what}`, { delivery, paid, step: from, days: DAYS_BEFORE }, lines)
          // one transaction, as setOrderStep sends it
          const answers = await send([...orderWrite(order.id, setStep(order.id, to), null), stepFollowsLines(order.id)])
          const after = await stepOfOrder(order.id)
          const moves = STEPS_FOR[delivery].includes(to) && to !== (from ?? 'placed')
          expect([what, answers[1]]).toEqual([what, moves ? [{ step: to }] : []])
          if (moves) {
            expect([what, after.step, after.days]).toEqual([what, to, stepDaysAfter(DAYS_BEFORE, to, today)])
            const stored = await storedOrder(order.id)
            // a paid order's lines take the state the step means, each build task follows, and the step agrees with the lines
            expect([what, stored.items.map((item) => item.state)]).toEqual([what, lines.map((line) => (paid ? lineStateFor(to, line.fromStock) : line.state))])
            if (paid) {
              for (const item of stored.items) {
                if (item.fromStock) continue
                if (item.state === 'to_build' || item.state === 'building') expect([what, item.taskId !== null, item.taskOpen]).toEqual([what, true, true])
                else if (item.taskId !== null) expect([what, item.taskOpen]).toEqual([what, false])
              }
              expect(planBuildTasks(stored)).toEqual({ create: [], remove: [] })
              expect([what, stepAfterLines({ delivery, step: to, paid: true, cancelled: false }, stored.items)]).toEqual([what, to])
            }
          } else if (!paid) expect([what, after.step]).toEqual([what, from])
        }
      }
    }
  }
})

test('an order\'s number is written the same by SQL and on a screen: at least four digits, a longer one whole', async () => {
  const numbers = [1, 12, 102, 999, 1000, 1042, 9999, 10000, 12345, 1234567]
  const values = text.join(numbers.map((number) => text`(${number}::int, 'A')`), text`, `)
  const [rows] = await send([text`select o.number, ${orderDigitsOf('o')} as digits, ${projectNameOf('o')} as name from (values ${values}) as o(number, customer_name) order by o.number`])
  expect(rows.map((row) => Number(row.number))).toEqual(numbers)
  for (const row of rows) {
    expect(row.digits).toBe(orderDigits(Number(row.number)))
    expect(row.name).toBe(orderLabel(Number(row.number), 'A'))
  }
})

test('refunded in full, as the shipping reads it in SQL, is what the customer is told: a stray Stripe payment given back on an order paid another way is not the order refunded', async () => {
  const cases: { paidCents: number | null; refundedCents: number | null; paidDay: string | null; paidVia: string | null }[] = []
  for (const [paidCents, refundedCents] of [[null, null], [0, 0], [5000, null], [5000, 4999], [5000, 5000], [5000, 6000], [null, 5000]] as const) {
    for (const [paidDay, paidVia] of [['2026-12-10', 'stripe'], ['2026-12-10', 'cash'], ['2026-12-10', 'transfer'], ['2026-12-10', 'other'], ['2026-12-10', null], [null, null], [null, 'cash']] as const) {
      cases.push({ paidCents, refundedCents, paidDay, paidVia })
    }
  }
  const values = text.join(cases.map((one, at) => text`(${at}::int, ${one.paidCents}::int, ${one.refundedCents}::int, ${one.paidDay}::date, ${one.paidVia}::text)`), text`, `)
  const [rows] = await send([text`select o.at, ${shippingRefunded} as refunded from (values ${values}) as o(at, stripe_paid_cents, refunded_cents, paid_day, paid_via) order by o.at`])
  expect(rows).toHaveLength(cases.length)
  for (const row of rows) expect(row.refunded, JSON.stringify(cases[Number(row.at)])).toBe(refundedAll(cases[Number(row.at)]))
  // the case it is for: paid in cash, a stray payment refunded in full
  expect(refundedAll({ paidCents: 5000, refundedCents: 5000, paidDay: '2026-12-10', paidVia: 'cash' })).toBe(false)
  expect(refundedAll({ paidCents: 5000, refundedCents: 5000, paidDay: '2026-12-10', paidVia: 'stripe' })).toBe(true)
})

test('a cancelled order is never moved, by hand or by a shipment', async () => {
  const order = await orderAt('Step cancelled', { delivery: 'shipping', paid: true, step: null }, [{ fromStock: false, state: 'to_build', task: null }])
  await database()`update orders set cancelled_at = now() where id = ${order.id}`
  await database()`insert into shipments (id, order_id, status) values (${crypto.randomUUID()}, ${order.id}, 'shipped')`
  const answers = await send([lockOrder(order.id), setStep(order.id, 'built'), stepAfterShipment(order.id), stepFollowsLines(order.id)])
  expect(answers.slice(1)).toEqual([[], [], []])
  expect((await stepOfOrder(order.id)).step).toBeNull()
})

test('the step follows the lines as stepAfterLines says: every pair of line states, at every step, paid or not, on a real database', async () => {
  test.setTimeout(600_000)
  const today = todayInStudio()
  for (const step of [null, ...STEPS_FOR.shipping]) {
    for (const first of ITEM_STATES) {
      for (const second of ITEM_STATES) {
        for (const stock of [true, false]) {
          if (stock && (second === 'to_build' || second === 'building')) continue
          for (const paid of [true, false]) {
            const what = `${step}: ${first}, ${second}${stock ? ' from stock' : ''}, ${paid ? 'paid' : 'unpaid'}`
            const lines: Line[] = [{ fromStock: false, state: first, task: null }, { fromStock: stock, state: second, task: null }]
            const order = await orderAt(`Step follows ${what}`, { delivery: 'shipping', paid, step }, lines)
            await send([lockOrder(order.id), stepFollowsLines(order.id)])
            const after = await stepOfOrder(order.id)
            const before = stepOf('shipping', step)
            const want = stepAfterLines({ delivery: 'shipping', step: before, paid, cancelled: false }, lines)
            expect([what, stepOf('shipping', after.step)]).toEqual([what, want])
            if (want !== before) expect([what, after.days]).toEqual([what, stepDaysAfter({}, want, today)])
          }
        }
      }
    }
  }
  // every line delivered, from stock included, is handed over: the delivery's own last step, from Built or below, never from an order not paid
  for (const delivery of DELIVERIES) {
    for (const step of [null, 'in_production', 'built'] as const) {
      for (const stockOnly of [true, false]) {
        const what = `${delivery} ${step}: every line delivered${stockOnly ? ', stock only' : ''}`
        const lines: Line[] = [{ fromStock: stockOnly, state: 'delivered', task: null }, { fromStock: true, state: 'delivered', task: null }]
        const order = await orderAt(`Step follows ${what}`, { delivery, paid: true, step }, lines)
        await send([lockOrder(order.id), stepFollowsLines(order.id)])
        const want = stepAfterLines({ delivery, step: stepOf(delivery, step), paid: true, cancelled: false }, lines)
        expect([what, want]).toEqual([what, delivery === 'pickup' ? 'picked_up' : 'delivered'])
        expect([what, (await stepOfOrder(order.id)).step]).toEqual([what, want])
      }
    }
  }
  // nothing to make: the lines say nothing, and the step stays where it was set
  const stockOnly = await orderAt('Step stock only', { delivery: 'pickup', paid: true, step: 'in_production' }, [{ fromStock: true, state: 'ready', task: null }])
  await send([lockOrder(stockOnly.id), stepFollowsLines(stockOnly.id)])
  expect((await stepOfOrder(stockOnly.id)).step).toBe('in_production')
})

test('an order moved while not paid has its lines catch up when it is paid: each takes the state of the step, and only a line still to make gets a build task', async () => {
  for (const delivery of DELIVERIES) {
    for (const step of [null, ...STEPS_FOR[delivery]]) {
      const what = `${delivery} at ${step}`
      const lines: Line[] = [{ fromStock: false, state: 'to_build', task: null }, { fromStock: true, state: 'to_build', task: null }, { fromStock: true, state: 'ready', task: null }]
      const order = await orderAt(`Step paid late ${what}`, { delivery, paid: false, step }, lines)
      const today = todayInStudio()
      const answers = await send([...orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null), stepFollowsLines(order.id)])
      expect([what, answers[1]]).toEqual([what, [{ paid: 1 }]])
      const at = stepOf(delivery, step)
      const stored = await storedOrder(order.id)
      expect([what, stored.items.map((item) => item.state)]).toEqual([what, lines.map((line) => lineStateWhenPaid(at, line))])
      if (at !== 'placed') expect([what, stored.items.map((item) => item.state)]).toEqual([what, lines.map((line) => lineStateFor(at, line.fromStock))])
      expect([what, stored.items.map((item) => item.taskId !== null)]).toEqual([what, lines.map((line) => !line.fromStock && (at === 'placed' || at === 'in_production'))])
      expect([what, stepOf(delivery, (await stepOfOrder(order.id)).step)]).toEqual([what, at])
    }
  }
  // Still at placed, only a line from stock that was waiting changes; every other line keeps what it holds
  // (lineStateWhenPaid, which the Orders list reads to know whether a payment could be taken back)
  const held: Line[] = [{ fromStock: false, state: 'building', task: null }, { fromStock: true, state: 'building', task: null }, { fromStock: false, state: 'ready', task: null }, { fromStock: true, state: 'delivered', task: null }, { fromStock: false, state: 'to_build', task: null }]
  const order = await orderAt('Step paid at placed', { delivery: 'shipping', paid: false, step: null }, held)
  const today = todayInStudio()
  const answers = await send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))
  expect(answers[1]).toEqual([{ paid: 1 }])
  expect((await storedOrder(order.id)).items.map((item) => item.state)).toEqual(held.map((line) => lineStateWhenPaid('placed', line)))
  expect(held.map((line) => lineStateWhenPaid('placed', line))).toEqual(['building', 'ready', 'ready', 'delivered', 'to_build'])
})

test('a shipment moves the step forward only: made it is shipped, arrived it is delivered and the lines with it; the last one voided it is built again', async () => {
  const sql = database()
  const today = todayInStudio()
  const order = await orderAt('Step shipment', { delivery: 'shipping', paid: true, step: null }, [{ fromStock: false, state: 'building', task: 'open' }])
  const [first, second] = [crypto.randomUUID(), crypto.randomUUID()]
  const made = () => send([lockOrder(order.id), stepAfterShipment(order.id)]).then((answers) => answers[1])
  const voided = () => send([lockOrder(order.id), stepAfterUnshipment(order.id)]).then((answers) => answers[1])

  // being bought is not yet a shipment
  await sql`insert into shipments (id, order_id, status) values (${first}, ${order.id}, 'buying')`
  expect(await made()).toEqual([])
  await sql`update shipments set status = 'shipped', shipped_at = now() where id = ${first}`
  expect(await made()).toEqual([{ step: 'shipped' }])
  expect((await linesOf(order.id)).map((line) => [line.state, line.done])).toEqual([['ready', true]])
  expect(await made()).toEqual([])

  await sql`update shipments set status = 'delivered', delivered_at = now() where id = ${first}`
  expect(await made()).toEqual([{ step: 'delivered' }])
  expect((await linesOf(order.id)).map((line) => line.state)).toEqual(['delivered'])
  expect((await stepOfOrder(order.id)).days).toEqual({ shipped: today, delivered: today })

  // Undo delivered on the label (the shipping's own batch: the lock, the shipment at index 1, the order's step last): out again, so Shipped again
  await sql`update shipments set shippo_transaction_id = ${`e2e-${first}`} where id = ${first}`
  const undone = await send(undoDelivered(order.id, first))
  expect(undone[1]).toEqual([{ id: first }])
  expect(undone[2]).toEqual([{ step: 'shipped' }])
  expect((await linesOf(order.id)).map((line) => line.state)).toEqual(['ready'])
  expect((await stepOfOrder(order.id)).days).toEqual({ shipped: today })
  // pressed again there is nothing to undo, and nothing moves
  expect((await send(undoDelivered(order.id, first))).slice(1)).toEqual([[], []])
  // a void or a removal never sends an order back out: only that press does
  expect((await send([lockOrder(order.id), stepAfterUndelivered(order.id)]))[1]).toEqual([])
  await sql`update shipments set status = 'delivered', delivered_at = now() where id = ${first}`
  expect(await made()).toEqual([{ step: 'delivered' }])

  // whatever the carrier says of the package when the delivery is undone (on its way, coming back, stuck), the order
  // reads Shipped: one step for a package that left and has not arrived. The shipment keeps the carrier's word.
  for (const to of ['in_transit', 'returned', 'failure'] as const) {
    const back = await send(undoDelivered(order.id, first, to))
    expect([to, back[1], back[2]]).toEqual([to, [{ id: first }], [{ step: 'shipped' }]])
    expect([to, (await sql`select status, delivered_at from shipments where id = ${first}`)[0]]).toEqual([to, { status: to, delivered_at: null }])
    expect([to, (await linesOf(order.id)).map((line) => line.state)]).toEqual([to, ['ready']])
    expect([to, (await stepOfOrder(order.id)).days]).toEqual([to, { shipped: today }])
    await sql`update shipments set status = 'delivered', delivered_at = now() where id = ${first}`
    expect([to, await made()]).toEqual([to, [{ step: 'delivered' }]])
  }
  // tracking typed by hand (a number, no label) is undone the same way
  await sql`update shipments set shippo_transaction_id = null, tracking_number = ${`E2E${first.slice(0, 8)}`} where id = ${first}`
  const byHand = await send(undoDelivered(order.id, first))
  expect([byHand[1], byHand[2]]).toEqual([[{ id: first }], [{ step: 'shipped' }]])
  await sql`update shipments set status = 'delivered', delivered_at = now() where id = ${first}`
  expect(await made()).toEqual([{ step: 'delivered' }])
  // a row with neither a label nor a number (a hand-over) is not undone, and the order stays where it is
  await sql`update shipments set tracking_number = null where id = ${first}`
  expect((await send(undoDelivered(order.id, first, 'in_transit'))).slice(1)).toEqual([[], []])
  expect((await stepOfOrder(order.id)).step).toBe('delivered')
  await sql`update shipments set shippo_transaction_id = ${`e2e-${first}`} where id = ${first}`

  // a second label on a delivered order does not take it back; voided while the first stands, nothing moves
  await sql`insert into shipments (id, order_id, status) values (${second}, ${order.id}, 'shipped')`
  expect(await made()).toEqual([])
  await sql`update shipments set status = 'voided' where id = ${second}`
  expect(await voided()).toEqual([])
  await sql`update shipments set status = 'voided' where id = ${first}`
  expect(await voided()).toEqual([{ step: 'built' }])
  expect((await linesOf(order.id)).map((line) => line.state)).toEqual(['ready'])
  expect((await stepOfOrder(order.id)).days).toEqual({ built: today })
  expect(await voided()).toEqual([])

  // a pickup handed over is picked up; a local delivery has no step for a shipment on its way
  const pickup = await orderAt('Step shipment pickup', { delivery: 'pickup', paid: true, step: 'ready_for_pickup' }, [{ fromStock: true, state: 'ready', task: null }])
  await sql`insert into shipments (id, order_id, status, delivered_at) values (${crypto.randomUUID()}, ${pickup.id}, 'delivered', now())`
  expect((await send([lockOrder(pickup.id), stepAfterShipment(pickup.id)]))[1]).toEqual([{ step: 'picked_up' }])
  const local = await orderAt('Step shipment local', { delivery: 'local_delivery', paid: true, step: 'built' }, [{ fromStock: true, state: 'ready', task: null }])
  const localShipment = crypto.randomUUID()
  await sql`insert into shipments (id, order_id, status) values (${localShipment}, ${local.id}, 'shipped')`
  expect((await send([lockOrder(local.id), stepAfterShipment(local.id)]))[1]).toEqual([])
  await sql`update shipments set status = 'delivered', delivered_at = now() where id = ${localShipment}`
  expect((await send([lockOrder(local.id), stepAfterShipment(local.id)]))[1]).toEqual([{ step: 'delivered' }])

  // set to delivered by hand while its tracking is still on its way: a later refresh does not take it back
  const hand = await orderAt('Step shipment by hand', { delivery: 'shipping', paid: true, step: 'delivered' }, [{ fromStock: true, state: 'delivered', task: null }])
  await sql`insert into shipments (id, order_id, status) values (${crypto.randomUUID()}, ${hand.id}, 'in_transit')`
  expect((await send([lockOrder(hand.id), stepAfterShipment(hand.id)]))[1]).toEqual([])
})

test('through the actions: the first line started makes the order In production, the last build task ticked makes it Built, a task reopened takes it back, and a step set by hand moves the lines', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const today = todayInStudio()
  const order = await makeOrder(`${PREFIX}Step through the actions`)
  const [chuck, chairs] = await addTwoLines(order.id)
  await send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))
  const [chuckLine, chairsLine] = await linesOf(order.id)
  expect((await stepOfOrder(order.id)).step).toBeNull()

  // a line started on the Schedule
  expect(await orderAct(page, baseURL, 'setItemState', { id: chuck, state: 'building' })).toContain('"ok":true')
  expect(await stepOfOrder(order.id)).toMatchObject({ step: 'in_production', days: { in_production: today } })

  // one build task ticked is not all of them; the last one is
  expect(await taskAct(page, baseURL, 'completeTask', { id: String(chuckLine.task) })).toContain('"ok":true')
  expect((await stepOfOrder(order.id)).step).toBe('in_production')
  expect(await taskAct(page, baseURL, 'completeTask', { id: String(chairsLine.task) })).toContain('"ok":true')
  expect(await stepOfOrder(order.id)).toMatchObject({ step: 'built', days: { in_production: today, built: today } })

  // reopened, the order is in production again and the built day is gone
  expect(await taskAct(page, baseURL, 'reopenTask', { id: String(chairsLine.task) })).toContain('"ok":true')
  expect((await stepOfOrder(order.id)).step).toBe('in_production')
  expect((await stepOfOrder(order.id)).days).toEqual({ in_production: today })

  // by hand to Shipped: both lines ready, both tasks ticked
  expect(await orderAct(page, baseURL, 'setOrderStep', { id: order.id, step: 'shipped' })).toContain('"ok":true')
  expect((await stepOfOrder(order.id)).step).toBe('shipped')
  expect((await linesOf(order.id)).map((line) => [line.state, line.done])).toEqual([['ready', true], ['ready', true]])

  // by hand back to Placed: both lines to build, their own tasks open again, and no second task
  expect(await orderAct(page, baseURL, 'setOrderStep', { id: order.id, step: 'placed' })).toContain('"ok":true')
  expect(await stepOfOrder(order.id)).toMatchObject({ step: 'placed', days: {} })
  expect((await linesOf(order.id)).map((line) => [line.state, line.task, line.done])).toEqual([['to_build', chuckLine.task, false], ['to_build', chairsLine.task, false]])

  // a step this delivery does not have, and a word that is no step, are refused and write nothing
  expect(await orderAct(page, baseURL, 'setOrderStep', { id: order.id, step: 'picked_up' })).toContain('This order has no such step.')
  expect(await orderAct(page, baseURL, 'setOrderStep', { id: order.id, step: 'done' })).toContain('Pick a step.')
  expect((await stepOfOrder(order.id)).step).toBe('placed')
  void chairs
})

test('an unpaid order can be set to any of its steps by hand: the step is stored alone, its lines wait', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const order = await makeOrder(`${PREFIX}Step unpaid by hand`)
  await addTwoLines(order.id)
  expect(await orderAct(page, baseURL, 'setOrderStep', { id: order.id, step: 'built' })).toContain('"ok":true')
  expect((await stepOfOrder(order.id)).step).toBe('built')
  expect((await linesOf(order.id)).map((line) => [line.state, line.task])).toEqual([['to_build', null], ['to_build', null]])
})

test('an order with a shipment row, whatever its status, is never marked not paid and never deleted: the shipment is the record of a label', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const sql = database()
  const words = 'This order has a shipping record. Cancel it instead.'
  for (const status of SHIPMENT_STATUSES) {
    // paid, nothing started: Mark not paid would take it, but for the shipment
    const paid = await orderAt(`Kept paid ${status}`, { delivery: 'shipping', paid: true, step: null }, [{ fromStock: false, state: 'to_build', task: 'open' }])
    await sql`insert into shipments (id, order_id, status) values (${crypto.randomUUID()}, ${paid.id}, ${status})`
    expect(await orderAct(page, baseURL, 'markOrderUnpaid', { id: paid.id })).toContain(words)
    expect((await send([lockOrder(paid.id), unpayOrder(paid.id)]))[1]).toEqual([])
    // not paid: Delete would take it, but for the shipment
    const unpaid = await orderAt(`Kept unpaid ${status}`, { delivery: 'shipping', paid: false, step: null }, [{ fromStock: false, state: 'to_build', task: null }])
    await sql`insert into shipments (id, order_id, status) values (${crypto.randomUUID()}, ${unpaid.id}, ${status})`
    expect(await orderAct(page, baseURL, 'deleteOrder', { id: unpaid.id })).toContain(words)
    expect((await send([lockOrder(unpaid.id), ...deleteOrderRows(unpaid.id, unpaid.projectId)]))[1]).toEqual([])
    const [kept] = await sql`select (select count(*)::int from orders where id = ${unpaid.id}) as orders, (select count(*)::int from shipments where order_id = ${unpaid.id}) as shipments, (select paid_day from orders where id = ${paid.id}) as paid_day`
    expect(kept).toMatchObject({ orders: 1, shipments: 1 })
    expect(kept.paid_day).not.toBeNull()
    // Cancel stays allowed, and keeps the record
    expect(await orderAct(page, baseURL, 'cancelOrder', { id: unpaid.id })).toContain('"ok":true')
    expect((await sql`select count(*)::int as n from shipments where order_id = ${unpaid.id}`)[0].n).toBe(1)
  }
  // With no shipment both go through as before
  const free = await orderAt('Kept none', { delivery: 'shipping', paid: true, step: null }, [{ fromStock: false, state: 'to_build', task: 'open' }])
  expect(await orderAct(page, baseURL, 'markOrderUnpaid', { id: free.id })).toContain('"ok":true')
  expect(await orderAct(page, baseURL, 'deleteOrder', { id: free.id })).toContain('"ok":true')
  expect(await sql`select id from orders where id = ${free.id}`).toEqual([])
})

// The list (/orders)

test('the list: its tabs are in the address; a status picked from a row\'s pill saves and the row moves to its group; Shipped... asks for the tracking first, and No tracking sets the step alone; an order not paid stays in Open and is paid from its own pill, asked once first when the payment could not be taken back', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const sql = database()
  const today = todayInStudio()
  const paid = async (name: string) => {
    const order = await makeOrder(`${PREFIX}${name}`)
    await addTwoLines(order.id)
    await send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))
    return order
  }
  const tracked = await paid('List tracked')
  const untracked = await paid('List untracked')
  const placed = await paid('List still to ship')
  const unpaid = await makeOrder(`${PREFIX}List unpaid`)
  await addTwoLines(unpaid.id)
  const cancelled = await makeOrder(`${PREFIX}List cancelled`)
  await sql`update orders set cancelled_at = now() where id = ${cancelled.id}`

  const tabs = page.getByRole('navigation', { name: 'Which orders' })
  const group = (label: string) => page.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: label, exact: true }) })
  const rowIn = (label: string, order: { number: number }) => group(label).getByRole('row').filter({ has: page.getByRole('link', { name: `Order ${orderNumber(order.number)}`, exact: true }) })
  const status = (order: { number: number }) => statusPill(page, order.number)
  const holds = (order: { number: number }, words: string) => expect(status(order)).toHaveAccessibleName(`Status of order ${orderNumber(order.number)}: ${words}`)

  // Open: grouped by step, the unpaid order among the paid ones with its mark; the cancelled one is not here
  await page.goto('/orders')
  await expect(tabs.getByRole('link', { name: /^Open \d+$/ })).toHaveAttribute('aria-current', 'page')
  await expect(rowIn('Placed', tracked)).toContainText('Build by')
  await expect(paymentPill(rowIn('Placed', unpaid), unpaid.number)).toHaveAccessibleName(`Payment of order ${orderNumber(unpaid.number)}: Unpaid`)
  await expect(page.getByRole('link', { name: `Order ${orderNumber(cancelled.number)}`, exact: true })).toHaveCount(0)
  // The status is a pill that opens a menu, not a select: its choices, the one it holds marked. Pressing it never opens the order
  await expect(page.getByRole('combobox')).toHaveCount(0)
  await holds(tracked, 'Placed')
  await status(tracked).click()
  await expect(page.getByRole('menu', { name: `Status of order ${orderNumber(tracked.number)}` }).getByRole('menuitemradio')).toHaveText(['Placed', 'In production', 'Built', 'Shipped...', 'Delivered'])
  // It is a menu and says so: nothing around it is announced as a dialog
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('menuitemradio', { name: 'Placed', exact: true })).toHaveAttribute('aria-checked', 'true')
  await expect(page.getByRole('menuitemradio', { name: 'Placed', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(status(tracked)).toBeFocused()
  await expect(page).toHaveURL(/\/orders$/)

  // One pick saves: the lines are being built, and the row is under In production
  await pickFrom(page, status(tracked), 'In production')
  await expect(rowIn('In production', tracked)).toHaveCount(1)
  expect((await stepOfOrder(tracked.id)).step).toBe('in_production')
  expect((await linesOf(tracked.id)).map((line) => line.state)).toEqual(['building', 'building'])

  // Shipped...: nothing is saved until the dialog is answered; Cancel leaves it where it was
  await pickFrom(page, status(tracked), 'Shipped...')
  const dialog = page.getByRole('dialog', { name: `Order ${orderNumber(tracked.number)} shipped` })
  await expect(dialog).toBeVisible()
  expect((await stepOfOrder(tracked.id)).step).toBe('in_production')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await holds(tracked, 'In production')

  // With the tracking: one shipment, the step Shipped, both lines ready and their build tasks ticked. The order has no email address, so no email
  await pickFrom(page, status(tracked), 'Shipped...')
  await dialog.getByLabel('Carrier').fill('UPS')
  await dialog.getByLabel('Tracking number').fill(`E2E-${crypto.randomUUID().slice(0, 8)}`)
  await expect(dialog.getByRole('switch', { name: 'Email the customer the tracking' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Add tracking' }).click()
  await expect(dialog).toBeHidden()
  await expect(rowIn('Shipped', tracked)).toHaveCount(1)
  expect(await stepOfOrder(tracked.id)).toMatchObject({ step: 'shipped', days: { shipped: today } })
  expect(await sql`select status, carrier from shipments where order_id = ${tracked.id}`).toEqual([{ status: 'shipped', carrier: 'UPS' }])
  expect((await linesOf(tracked.id)).map((line) => [line.state, line.done])).toEqual([['ready', true], ['ready', true]])
  expect(await sql`select 1 from order_emails where order_id = ${tracked.id}`).toEqual([])

  // No tracking: the step alone, no shipment
  await pickFrom(page, status(untracked), 'Shipped...')
  const second = page.getByRole('dialog', { name: `Order ${orderNumber(untracked.number)} shipped` })
  await second.getByRole('button', { name: 'No tracking' }).click()
  await expect(second).toBeHidden()
  await expect(rowIn('Shipped', untracked)).toHaveCount(1)
  expect(await sql`select 1 from shipments where order_id = ${untracked.id}`).toEqual([])
  // Shipped by hand, it is not waiting to ship any more, though it has no shipment; an order still to ship is
  const board = await context.newPage()
  await board.goto('/orders/shipping')
  await expect(board.getByRole('heading', { level: 1, name: 'Shipping' })).toBeVisible()
  const waiting = board.getByRole('region', { name: 'Waiting to ship' })
  const onBoard = (order: { number: number }) => waiting.getByRole('link', { name: `Order ${orderNumber(order.number)}`, exact: true })
  await expect(onBoard(placed)).toHaveCount(1)
  await expect(onBoard(untracked)).toHaveCount(0)
  await board.close()

  // Delivered leaves Open for Done; set back from there, it returns
  await pickFrom(page, status(untracked), 'Delivered')
  await expect(page.getByRole('link', { name: `Order ${orderNumber(untracked.number)}`, exact: true })).toHaveCount(0)
  await tabs.getByRole('link', { name: 'Done', exact: true }).click()
  await expect(page).toHaveURL(/\/orders\?tab=done$/)
  await expect(rowIn('Done', untracked)).toHaveCount(1)
  await pickFrom(page, status(untracked), 'Built')
  await expect(page.getByRole('link', { name: `Order ${orderNumber(untracked.number)}`, exact: true })).toHaveCount(0)
  expect((await stepOfOrder(untracked.id)).step).toBe('built')

  // There is no Unpaid tab: its old address is Open, where an order not paid simply is
  await page.goto('/orders?tab=unpaid')
  await expect(tabs.getByRole('link')).toHaveCount(3)
  await expect(tabs.getByRole('link', { name: /Unpaid/ })).toHaveCount(0)
  await expect(tabs.getByRole('link', { name: /^Open \d+$/ })).toHaveAttribute('aria-current', 'page')
  await expect(rowIn('Placed', unpaid)).toHaveCount(1)
  await expect(rowIn('Shipped', tracked)).toHaveCount(1)

  // An order that owes money stays in Open whatever its step: delivered by hand and not paid, it is under Delivered
  await pickFrom(page, status(unpaid), 'Delivered')
  await expect(rowIn('Delivered', unpaid)).toHaveCount(1)
  expect((await stepOfOrder(unpaid.id)).step).toBe('delivered')
  expect((await paidOf(unpaid.id)).paid).toBeNull()

  // Its money is the same kind of pill. Its menu is the ways an order is paid by hand; nothing is saved by opening it.
  // Delivered, its payment could not be taken back (its lines are delivered with it, and Not paid after all is
  // then refused), so each way says it asks first
  const money = paymentPill(page, unpaid.number)
  await expect(money).toHaveAccessibleName(`Payment of order ${orderNumber(unpaid.number)}: Unpaid`)
  await money.click()
  await expect(page.getByRole('menu', { name: `Payment of order ${orderNumber(unpaid.number)}` }).getByRole('menuitemradio')).toHaveText(['Unpaid', 'Paid by Shopify...', 'Paid by cash...', 'Paid by transfer...', 'Paid another way...'])
  await expect(page.getByRole('menuitemradio', { name: 'Unpaid', exact: true })).toHaveAttribute('aria-checked', 'true')
  // From the keyboard: Escape gives the pill its focus back, Enter opens it again, two arrows down and Enter pick cash.
  // That lands on one small confirm, not on a write, with focus on Cancel: a second Enter pays nothing
  await page.keyboard.press('Escape')
  await expect(money).toBeFocused()
  expect((await paidOf(unpaid.id)).paid).toBeNull()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitemradio', { name: 'Unpaid', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: 'Paid by cash...', exact: true })).toBeFocused()
  await page.keyboard.press('Enter')
  const sure = page.getByRole('dialog', { name: `Mark order ${orderNumber(unpaid.number)} paid?` })
  await expect(sure).toBeVisible()
  await expect(sure.getByText(/^\$[\d,.]+ by cash\. This cannot be undone here\.$/)).toBeVisible()
  await expect(sure.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused()
  expect((await paidOf(unpaid.id)).paid).toBeNull()
  await page.keyboard.press('Enter')
  await expect(sure).toBeHidden()
  expect((await paidOf(unpaid.id)).paid).toBeNull()
  await expect(money).toHaveAccessibleName(`Payment of order ${orderNumber(unpaid.number)}: Unpaid`)
  // Asked again and answered Mark paid, it is paid once
  await pickFrom(page, money, 'Paid by cash...')
  await sure.getByRole('button', { name: 'Mark paid', exact: true }).click()
  await expect(sure).toBeHidden()
  // Paid in full today, by the order page's own action: its lines take what its step means, and no build task is made for work done
  await expect.poll(async () => (await paidOf(unpaid.id)).paid).toBe(today)
  expect(await paidOf(unpaid.id)).toMatchObject({ paid: today, via: 'cash' })
  expect((await linesOf(unpaid.id)).map((line) => [line.state, line.task])).toEqual([['delivered', null], ['delivered', null]])
  // No press on either pill opened the order
  await expect(page).toHaveURL(/\/orders\?tab=unpaid$/)
  // Delivered and paid, it leaves Open for Done, where its money still reads as a pill
  await expect(page.getByRole('link', { name: `Order ${orderNumber(unpaid.number)}`, exact: true })).toHaveCount(0)
  await tabs.getByRole('link', { name: 'Done', exact: true }).click()
  await expect(rowIn('Done', unpaid)).toHaveCount(1)
  await expect(paymentPill(rowIn('Done', unpaid), unpaid.number)).toHaveAccessibleName(`Payment of order ${orderNumber(unpaid.number)}: Paid`)

  // Not paid after all, from the list: the order page's own confirm, two presses; then it owes again and is back in Open
  await pickFrom(page, paymentPill(rowIn('Done', unpaid), unpaid.number), 'Not paid after all...')
  const undo = page.getByRole('dialog', { name: `Mark order ${orderNumber(unpaid.number)} not paid?` })
  await undo.getByRole('button', { name: 'Not paid after all', exact: true }).click()
  await undo.getByRole('button', { name: 'Mark not paid?', exact: true }).click()
  // Its lines were delivered with the payment, so work has started: the page's own refusal, in its dialog
  await expect(undo.getByText('Work has started. Cancel the order instead.')).toBeVisible()
  await undo.getByRole('button', { name: 'Keep as paid', exact: true }).click()
  await expect(undo).toBeHidden()
  expect((await paidOf(unpaid.id)).paid).toBe(today)
  // One nothing has started on can be undone: paid and still placed, it goes back to Unpaid where it is
  await tabs.getByRole('link', { name: /^Open \d+$/ }).click()
  await pickFrom(page, paymentPill(page, placed.number), 'Not paid after all...')
  const undone = page.getByRole('dialog', { name: `Mark order ${orderNumber(placed.number)} not paid?` })
  await undone.getByRole('button', { name: 'Not paid after all', exact: true }).click()
  await undone.getByRole('button', { name: 'Mark not paid?', exact: true }).click()
  await expect(undone).toBeHidden()
  await expect(paymentPill(rowIn('Placed', placed), placed.number)).toHaveAccessibleName(`Payment of order ${orderNumber(placed.number)}: Unpaid`)
  expect((await paidOf(placed.id)).paid).toBeNull()
  // Still at Placed with nothing started, its payment can be taken back (it just was): one press pays it, with no question
  await paymentPill(page, placed.number).click()
  await expect(page.getByRole('menu', { name: `Payment of order ${orderNumber(placed.number)}` }).getByRole('menuitemradio')).toHaveText(['Unpaid', 'Paid by Shopify', 'Paid by cash', 'Paid by transfer', 'Paid another way'])
  await page.getByRole('menuitemradio', { name: 'Paid by transfer', exact: true }).click()
  await expect.poll(async () => (await paidOf(placed.id)).paid).toBe(today)
  expect(await paidOf(placed.id)).toMatchObject({ paid: today, via: 'transfer' })
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(paymentPill(rowIn('Placed', placed), placed.number)).toHaveAccessibleName(`Payment of order ${orderNumber(placed.number)}: Paid`)

  // Cancelled: its own tab, with no status to set and no money to mark
  await tabs.getByRole('link', { name: 'Cancelled', exact: true }).click()
  await expect(rowIn('Cancelled', cancelled)).toHaveCount(1)
  await expect(rowIn('Cancelled', cancelled).getByRole('button')).toHaveCount(0)
  await expect(rowIn('Cancelled', cancelled).getByText('Unpaid', { exact: true })).toBeVisible()

  // A tab that is not one is Open
  await page.goto('/orders?tab=everything')
  await expect(tabs.getByRole('link', { name: /^Open \d+$/ })).toHaveAttribute('aria-current', 'page')
  await expect(rowIn('Shipped', tracked)).toHaveCount(1)
  expect(errors).toEqual([])
})

// The order's own page (/orders/<id>)

test("the order's page: its steps in a row, each with the day it was reached; the next step's button and a step pressed save at once, forward and back; Shipped asks for the tracking first; an unpaid order moves too", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const sql = database()
  const today = todayInStudio()
  const day = formatDay(today, today)
  const order = await makeOrder(`${PREFIX}Step on its page`)
  await addTwoLines(order.id)
  await send(orderWrite(order.id, payOrder({ id: order.id, paidDay: today, paidVia: 'cash', dueDay: addDays(today, 30) }), null))

  await page.goto(`/orders/${order.id}`)
  const status = card(page, 'Status')
  const row = status.getByRole('list', { name: 'Status of the order' })
  const step = (label: string) => row.getByRole('button', { name: label, exact: true })
  const current = row.locator('button[aria-current="step"]')
  await expect(row.getByRole('button')).toHaveText(['Placed', 'In production', 'Built', 'Shipped', 'Delivered'])
  await expect(current).toHaveText('Placed')
  // Placed says its day; a step not reached says none
  await expect(row.getByRole('listitem')).toHaveText([`Placed${day}`, 'In production', 'Built', 'Shipped', 'Delivered'])
  await expect(status.getByText(`Build by ${formatDay(addDays(today, 30), today)}`, { exact: true })).toBeVisible()

  // The one button sets the usual next step, at once: the lines are being built
  await status.getByRole('button', { name: 'Mark in production' }).click()
  await expect(current).toHaveText('In production')
  await expect.poll(async () => (await stepOfOrder(order.id)).step).toBe('in_production')
  expect((await linesOf(order.id)).map((line) => line.state)).toEqual(['building', 'building'])
  await expect(row.getByRole('listitem').nth(1)).toHaveText(`In production${day}`)
  await expect(status.getByRole('button', { name: 'Mark built' })).toBeVisible()

  // A step pressed saves too, and may skip one: Built makes both lines ready and ticks their build tasks,
  // and the day to build by is no longer said
  await step('Built').click()
  await expect(current).toHaveText('Built')
  await expect.poll(async () => (await stepOfOrder(order.id)).step).toBe('built')
  expect((await linesOf(order.id)).map((line) => [line.state, line.done])).toEqual([['ready', true], ['ready', true]])
  await expect(status.getByText(/^Build by/)).toHaveCount(0)

  // Shipped asks for the tracking first: nothing is saved until it is answered, and Cancel leaves it at Built
  await status.getByRole('button', { name: 'Mark shipped...' }).click()
  const dialog = page.getByRole('dialog', { name: `Order ${orderNumber(order.number)} shipped` })
  await expect(dialog).toBeVisible()
  expect((await stepOfOrder(order.id)).step).toBe('built')
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await expect(current).toHaveText('Built')
  // The step itself asks the same; No tracking sets the step alone
  await step('Shipped').click()
  await dialog.getByRole('button', { name: 'No tracking' }).click()
  await expect(dialog).toBeHidden()
  await expect(current).toHaveText('Shipped')
  expect(await stepOfOrder(order.id)).toMatchObject({ step: 'shipped', days: { shipped: today } })
  expect(await sql`select 1 from shipments where order_id = ${order.id}`).toEqual([])

  // Delivered is the last step: no button under the row. Pressed back to In production (a mistake put right)
  // nothing is asked, the later days are forgotten and the lines are being built again
  await status.getByRole('button', { name: 'Mark delivered' }).click()
  await expect(current).toHaveText('Delivered')
  await expect(status.getByRole('button', { name: /^Mark / })).toHaveCount(0)
  await step('In production').click()
  await expect(current).toHaveText('In production')
  await expect.poll(async () => (await stepOfOrder(order.id)).step).toBe('in_production')
  expect((await stepOfOrder(order.id)).days).toEqual({ in_production: today })
  expect((await linesOf(order.id)).map((line) => [line.state, line.done])).toEqual([['building', false], ['building', false]])
  await expect(row.getByRole('listitem')).toHaveText([`Placed${day}`, `In production${day}`, 'Built', 'Shipped', 'Delivered'])

  // An order that is not paid moves the same way, its mark still Unpaid; a pickup has its own steps
  const unpaid = await makeOrder(`${PREFIX}Step unpaid on its page`)
  await addTwoLines(unpaid.id)
  await sql`update orders set delivery = 'local_delivery' where id = ${unpaid.id}`
  await page.goto(`/orders/${unpaid.id}`)
  await expect(row.getByRole('button')).toHaveText(['Placed', 'In production', 'Built', 'Delivered'])
  await expect(status.getByText(/^Build by/)).toHaveCount(0)
  await status.getByRole('button', { name: 'Mark in production' }).click()
  await expect(current).toHaveText('In production')
  await expect.poll(async () => (await stepOfOrder(unpaid.id)).step).toBe('in_production')
  expect((await linesOf(unpaid.id)).map((line) => [line.state, line.task])).toEqual([['to_build', null], ['to_build', null]])
  await expect(page.locator('header', { has: page.getByRole('heading', { level: 1 }) }).getByText('Unpaid', { exact: true })).toBeVisible()

  // A cancelled order has no steps
  await sql`update orders set cancelled_at = now() where id = ${unpaid.id}`
  await page.reload()
  await expect(status).toHaveCount(0)
  expect(errors).toEqual([])
})
