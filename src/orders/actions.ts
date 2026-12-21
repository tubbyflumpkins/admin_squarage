'use server'

import { eq, sql } from 'drizzle-orm'
import { ZodError, z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { catalogVariants, orderItems, orders } from '@/db/schema'
import { compareDays, isDay, todayInStudio, type Day } from '@/kit/days'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { ORDER_CHANGED as CHANGED, closeFirst } from '@/payments/close'
import { STRIPE_HOLDS_ORDER, STRIPE_HOLDS_PAYMENT, stripeHolds, stripeKeepsOrder } from '@/payments/rules'
import { getLeadTimeDays } from '@/settings/queries'
import { addressFormSchema, addressTextOf, parseShipTo } from '@/shipping/labels'
import { changeAddress } from '@/shipping/shipStatements'
import { addressFieldsOf, noAddress, sameFields } from './address'
import { MAX_ORDER_CENTS, TOO_MUCH } from './money'
import { DELIVERIES, ITEM_STATES, ORDER_STEPS, type Delivery, type ItemState, type OrderStep } from './order'
import { getBuildOrder, orderHasLabel, orderHasShipment, type BuildOrder } from './queries'
import { HAND_PAID_VIAS, ORDER_CANCELLED as CANCELLED, ORDER_NOT_PAID as NOT_PAID, dueDayFor, dueDayProblem, stateProblem, unpayProblem } from './rules'
import { addLine, cancelOrderRow, deleteOrderRows, detailsAsRead, linesOf, newOrderRows, payOrder, projectNameOf, removeLine, saveLine, saveReceipt, setDueDay, setLineState, setStep, stepFollowsLines, stripePaymentWaiting, unpayOrder } from './statements'
import { stepOf, stepProblem } from './steps'
import { database, fromRead, sendCheckedOrder, sendClosedOrder, writeClosedOrder, writeNewOrder, writeOrder } from './write'

// Every action here is the orders section's (admin only). An order owns its project from the moment it is
// made: the project's name is always `Order <number> · <customer name>`, written here in SQL because the
// number is the database's (an identity), and rewritten in the same statement when the name changes.
//
// Paying, and the build tasks (the rule is planBuildTasks, in buildTasks.ts): a paid order that is not cancelled
// has one build task for each line to make. Every action that can change that hands over one transaction
// (writeOrder): the order's row locked, its own guarded write, then the build tasks reconciled in SQL from the
// rows as they are (statements.ts). What an action reads before that only chooses the words of a refusal:
// nothing it read decides what the transaction writes.
//
// The step (steps.ts): one saved step per order. A write that changes a line's state, or which lines there are,
// ends with stepFollowsLines in the same transaction, so the step and the lines never disagree; setOrderStep
// moves the lines the other way.
//
// Stripe (src/payments): a write that changes what a customer would pay (a line, shipping or tax) or what the
// open session was made with (the email, the delivery), pays the order, cancels it or deletes it first closes the order's open Checkout Session (closeFirst), and its
// transaction carries the guard that the stored session is still the one closed (writeClosedOrder,
// sendClosedOrder). Stripe paying right now, or not answering, refuses the change; a session stored in between
// stops the write ("This order changed. Try again."). The other writes leave the session alone.

const GONE = 'That order is gone.'
const ITEM_GONE = 'That item is gone.'
const PRODUCT_GONE = 'That product is gone.'
const PAID = 'A paid order cannot be deleted. Cancel it instead.'
const CHECK = 'Check the marked fields.'
const ALREADY_PAID = 'This order is already paid.'
const NO_ITEMS = 'Add an item first.'
const LAST_ITEM = 'A paid order keeps at least one item.'
const SAVE_FAILED = 'That did not save. Try again.'
const ITEM_CHANGED = 'An item on this order was removed. Close this and open it again.'
// A form saved over an order that is no longer what it opened with: nothing is written, and the form is opened again on what is there now
const STALE = 'This order changed. Close this and open it again.'
const TOO_MANY = 'Keep an order under 100 items.'
const NAME_ALONE = 'Add the street, city, state and ZIP.'
// A shipment's row is the record of a label (money at Shippo), so its order stays: it is cancelled, never unpaid or deleted
const HAS_SHIPMENT = 'This order has a shipping record. Cancel it instead.'

const id = z.string().min(1).max(255)
const customerName = z
  .string({ error: 'Write a name.' })
  .trim()
  .min(1, 'Write a name.')
  .max(200, 'Keep the name under 200 characters.')
const customerEmail = z
  .string()
  .trim()
  .max(320, 'Keep the email under 320 characters.')
  .refine((text) => text === '' || z.email().safeParse(text).success, 'Use an email address like name@example.com.')
const title = z.string({ error: 'Write the item.' }).trim().min(1, 'Write the item.').max(500, 'Keep the item under 500 characters.')
const unitCents = z
  .number({ error: 'Enter a price.' })
  .int('Enter a price in cents.')
  .min(0, 'Enter a price of zero or more.')
  .max(MAX_ORDER_CENTS, TOO_MUCH)
const amount = z
  .number({ error: 'Enter an amount.' })
  .int('Enter an amount in cents.')
  .min(0, 'Enter an amount of zero or more.')
  .max(MAX_ORDER_CENTS, TOO_MUCH)
const QUANTITY = 'Use a whole number from 1 to 999.'

const createSchema = z.object({ customerName })
// What a form opened with, sent back as it was stored: read as it is, never trimmed or checked as a new value would be
const stored = z.string().max(2000)
const storedCents = z.number().int()
const detailsSchema = z.object({
  id,
  customerName,
  customerEmail,
  customerPhone: z.string().trim().max(40, 'Keep the phone under 40 characters.'),
  delivery: z.enum(DELIVERIES, { error: 'Pick shipping, local delivery or pickup.' }),
  channel: z.string().trim().max(100, 'Keep this under 100 characters.'),
  // The address, as its form's fields. All five empty: none was typed, and the stored address stays as it is
  shipName: z.string().trim().max(100, 'Keep the name under 100 characters.'),
  line1: z.string().trim().max(100, 'Keep the street under 100 characters.'),
  line2: z.string().trim().max(100, 'Keep line 2 under 100 characters.'),
  city: z.string().trim().max(60, 'Keep the city under 60 characters.'),
  state: z.string().trim().max(20, 'Write the two-letter state.'),
  postalCode: z.string().trim().max(20, 'Write a 5 digit ZIP.'),
  // What the form opened with, each field as it showed it: the save is refused when the order no longer reads so.
  // Required: the form holds every field, so no caller may save without saying what it read
  opened: z.object({
    customerName: stored, customerEmail: stored, customerPhone: stored, delivery: stored, channel: stored,
    shipName: stored, line1: stored, line2: stored, city: stored, state: stored, postalCode: stored,
  }),
})
const moneySchema = z.object({ id, shippingCents: amount, taxCents: amount })
const addItemSchema = z.object({ orderId: id, title, unitCents })
const pickedItemSchema = z.object({ orderId: id, variantId: id })
const quantity = z.number({ error: QUANTITY }).int(QUANTITY).min(1, QUANTITY).max(999, QUANTITY)
const collection = z.string().trim().max(100, 'Keep the collection under 100 characters.')
const fromStock = z.boolean({ error: 'Say whether it is from stock.' })
const updateItemSchema = z.object({ id, title, collection, quantity, unitCents, fromStock })
const receiptSchema = z.object({
  id,
  lines: z.array(z.object({ id: id.nullable(), variantId: id.nullable(), title, collection, quantity, unitCents, fromStock })).max(100, TOO_MANY),
  removed: z.array(id).max(200, TOO_MANY),
  shippingCents: amount,
  taxCents: amount,
  // The order as the form opened with it: the save is refused when it is no longer so (saveReceipt, `changed`)
  opened: z.object({
    lines: z.array(z.object({ id, title: stored, collection: stored, quantity: z.number().int(), unitCents: storedCents, fromStock: z.boolean() })).max(300, TOO_MANY),
    shippingCents: storedCents,
    taxCents: storedCents,
    paid: z.boolean(),
  }),
})
const byId = z.object({ id })
const paidSchema = z.object({
  id,
  paidDay: z
    .string({ error: 'Pick a day.' })
    .refine(isDay, 'Pick a real day.')
    .refine((day) => !isDay(day) || compareDays(day, todayInStudio()) <= 0, 'Pick today or a day before it.'),
  paidVia: z.enum(HAND_PAID_VIAS, { error: 'Pick how it was paid.' }),
})
const dueSchema = z.object({ id, dueDay: z.string({ error: 'Pick a day.' }).refine(isDay, 'Pick a real day.') })
const stateSchema = z.object({ id, state: z.enum(ITEM_STATES, { error: 'Pick a state.' }) })
const stepSchema = z.object({ id, step: z.enum(ORDER_STEPS, { error: 'Pick a step.' }) })


/** Whether the order is still there: what a write that changed nothing tells apart (gone, or too much). */
async function orderExists(orderId: string): Promise<boolean> {
  const [row] = await database().select({ id: orders.id }).from(orders).where(eq(orders.id, orderId)).limit(1)
  return row !== undefined
}

/**
 * A new order, typed in by hand: the customer's name, placed today, unpaid, and its own project. The project and
 * the order are written in one transaction (newOrderRows); the project is named from the order's row in the same
 * transaction (the number is the database's), so its empty placeholder name is never seen.
 */
export async function createOrder(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('orders')
    const data = createSchema.parse(input)
    const orderId = crypto.randomUUID()
    await writeNewOrder(orderId, newOrderRows({ id: orderId, projectId: crypto.randomUUID(), source: 'manual', customerName: data.customerName, placedDay: todayInStudio() }))
    return ok({ id: orderId })
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * The customer, from the one Customer form: name, email, phone, delivery, where the order came from, and the
 * address as its fields. The project's name follows the name, in the same statement. The order's open Stripe
 * session was made with its email (the receipt goes there) and its delivery (the rate's name, and whether an
 * address is asked for), so a change to either closes it first and the save carries its guard, as the other
 * writers do. A name, phone, address or channel change alone asks Stripe nothing. Whether either changed is read
 * before the save: a session stored after that read is the guard's.
 *
 * The address: with none of its fields typed, or on a pickup (which has none), the stored address stays as it
 * is. So does one the form sent back as it opened with it (addressFieldsOf, worked out again here from the
 * stored row): it is not checked, not written, and nothing is marked. An address that was changed must be whole
 * (a street, a city, a two-letter state, a ZIP: addressFormSchema, the rules a label needs), and is written as
 * data and as text together by the shipping's own statement (changeAddress: `ship_to` and `address` in one
 * update, a paid order marked changed after payment), in the same transaction as the rest. So the order's
 * address is changed in one place, and the label reads what this form saved. A name to ship to with no address
 * typed or stored is refused on its field (NAME_ALONE), never dropped quietly.
 */
export async function saveOrderDetails(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = detailsSchema.parse(input)
    const store = database()
    const [before] = await store
      .select({
        customerName: orders.customerName, customerEmail: orders.customerEmail, customerPhone: orders.customerPhone, delivery: orders.delivery, channel: orders.channel,
        address: orders.address, shipTo: orders.shipTo, shipToText: sql<string | null>`${orders.shipTo}::text`, cancelledAt: orders.cancelledAt,
      })
      .from(orders)
      .where(eq(orders.id, data.id))
      .limit(1)
    if (!before) return fromRead(fail(GONE))
    const storedAddress = addressFieldsOf(parseShipTo(before.shipTo), before.address ?? '', before.customerName)
    // The form holds every field, so saved over an order that changed while it was open (another tab)
    // it would put the old values back without a word: refused, from what it says it opened with
    const now: Record<keyof typeof data.opened, string> = {
      customerName: before.customerName, customerEmail: before.customerEmail, customerPhone: before.customerPhone ?? '', delivery: before.delivery, channel: before.channel ?? '', ...storedAddress,
    }
    if ((Object.keys(now) as (keyof typeof now)[]).some((key) => data.opened[key] !== now[key])) return fromRead(fail(STALE))
    const typed = data.delivery !== 'pickup' && !noAddress(data)
    // A name to ship to, typed with no address to go with it (none typed, none stored as fields): it would be dropped without a word
    if (data.delivery !== 'pickup' && !typed && noAddress(storedAddress) && data.shipName !== '' && data.shipName !== data.customerName) {
      return fail(CHECK, { shipName: NAME_ALONE })
    }
    // The name a label goes to is the customer's unless another was typed
    const sent = { shipName: data.shipName === '' ? data.customerName : data.shipName, line1: data.line1, line2: data.line2, city: data.city, state: data.state, postalCode: data.postalCode }
    const moved = typed && !sameFields(sent, storedAddress)
    const to = moved ? addressFormSchema.parse({ ...sent, name: sent.shipName }) : null
    // The shipping's statement leaves a cancelled order's address alone: said here, before anything is written
    if (to !== null && before.cancelledAt !== null) return fromRead(fail(CANCELLED))
    const save = sql`
      with saved as (
        update orders set customer_name = ${data.customerName}, customer_email = ${data.customerEmail}, customer_phone = nullif(${data.customerPhone}, ''),
          delivery = ${data.delivery}, channel = ${data.channel}, updated_at = now()
        where id = ${data.id}
        returning project_id, number, customer_name
      ), named as (
        update projects set name = ${projectNameOf('saved')}, updated_at = now()
        from saved
        where projects.id = saved.project_id and projects.name is distinct from ${projectNameOf('saved')}
        returning projects.id
      )
      select project_id from saved
    `
    // What was just read decided all of the above: the save is stopped if the row is no longer that (detailsAsRead)
    const asRead = detailsAsRead(data.id, {
      customerName: before.customerName, customerEmail: before.customerEmail, customerPhone: before.customerPhone ?? '', delivery: before.delivery, channel: before.channel ?? '',
      address: before.address ?? '', shipTo: before.shipToText ?? null, cancelled: before.cancelledAt !== null,
    })
    const statements = [
      asRead,
      save,
      ...(to !== null
        ? [
            changeAddress({
              orderId: data.id,
              name: to.name,
              address: { line1: to.line1, ...(to.line2 === '' ? {} : { line2: to.line2 }), city: to.city, state: to.state, postal_code: to.postalCode, country: 'US' },
              text: addressTextOf(to),
              at: new Date(),
            }),
          ]
        : []),
    ]
    let saved: Record<string, unknown>[]
    if (before.customerEmail !== data.customerEmail || before.delivery !== data.delivery) {
      const shut = await closeFirst(data.id)
      if ('refusal' in shut) return fail(shut.refusal)
      const answers = await sendClosedOrder(data.id, statements, shut.closed)
      if (!answers) return fail(CHANGED)
      saved = answers[1]
    } else {
      const answers = await sendCheckedOrder(data.id, statements)
      if (!answers) return fail(CHANGED)
      saved = answers[1]
    }
    // Nothing saved: the order is gone, and the page that asked still shows it
    if (saved.length === 0) return fromRead(fail(GONE))
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Shipping and tax. Refused when the total would pass what an order can hold (checked in the write itself).
 * One transaction behind the order's lock, as every order write is, so the lines the check adds up are the ones
 * there when it runs: a line being added at the same moment waits, or is counted. The order's open Stripe
 * session is closed first, and the transaction carries its guard. No line changes, so there is no reconcile.
 */
export async function saveOrderMoney(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = moneySchema.parse(input)
    const shut = await closeFirst(data.id)
    if ('refusal' in shut) return fail(shut.refusal)
    const save = sql`
      update orders o set shipping_cents = ${data.shippingCents}, tax_cents = ${data.taxCents}, updated_at = now()
      where o.id = ${data.id} and ${data.shippingCents}::bigint + ${data.taxCents}::bigint + ${linesOf()} <= ${MAX_ORDER_CENTS}
      returning o.id
    `
    const answers = await sendClosedOrder(data.id, [save], shut.closed)
    if (!answers) return fail(CHANGED)
    const [saved] = answers
    if (saved.length === 0) return fail((await orderExists(data.id)) ? TOO_MUCH : GONE)
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * A refusal of the receipt's form with each line's fields marked by where they are (`lines.2.title`): failureOf
 * marks a field by the first part of its path alone, which would give every line one mark between them.
 */
function receiptFailure(error: ZodError): ActionResult<never> {
  const fields: Record<string, string> = {}
  for (const issue of error.issues) if (issue.path.length > 0) fields[issue.path.join('.')] ??= issue.message
  return fail(fields.lines ?? fields.removed ?? CHECK, fields)
}

/**
 * The whole receipt, from its one form, saved at once or not at all: each line as it now is (a stored one by its
 * id; a new one with none, which may point at the product variant it was picked from), the lines removed,
 * shipping and tax. One transaction behind the order's lock (saveReceipt, one statement), then the build tasks
 * reconciled and the step following the lines, as after every write that changes a line. The order's open
 * Stripe session is closed first, and the transaction carries its guard. Refused, with nothing written, when a
 * listed line is no longer the order's (removed in another tab), when the order is no longer what the form
 * opened with (`opened`: a line it showed, shipping, tax, or whether it is paid changed in another tab or by a
 * payment while the form was open; STALE), when the total would pass what an order can hold, or when it would
 * leave a paid order with no line: the statement itself decides each, from the rows as they are. Nothing here charges or refunds: an order Stripe paid then says, on its page, that Stripe took
 * another amount (stripeDifference), and the form says so before the save.
 */
export async function saveOrderReceipt(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const parsed = receiptSchema.safeParse(input)
    if (!parsed.success) return receiptFailure(parsed.error)
    const data = parsed.data
    const kept = data.lines.flatMap((line) => (line.id === null ? [] : [line.id]))
    // A line listed twice, or listed and removed: no form of this app sends that
    if (new Set([...kept, ...data.removed]).size !== kept.length + data.removed.length) return fail(SAVE_FAILED)
    // Every stored line the form keeps or removes is one it opened with: no form of this app sends another
    const shown = new Set(data.opened.lines.map((line) => line.id))
    if (shown.size !== data.opened.lines.length || [...kept, ...data.removed].some((line) => !shown.has(line))) return fail(SAVE_FAILED)
    const shut = await closeFirst(data.id)
    if ('refusal' in shut) return fail(shut.refusal)
    // A new line's id is made here, never taken from the form
    const lines = data.lines.map((line) => ({ ...line, id: line.id ?? crypto.randomUUID(), isNew: line.id === null, variantId: line.id === null ? line.variantId : null }))
    const receipt = saveReceipt({ orderId: data.id, lines, removed: data.removed, shippingCents: data.shippingCents, taxCents: data.taxCents, opened: data.opened })
    const answers = await writeClosedOrder(data.id, receipt, shut.closed, [stepFollowsLines(data.id)])
    if (!answers) return fail(CHANGED)
    const [answer] = answers
    if (!answer) return fail(GONE)
    if (Number(answer.saved) !== 1) {
      if (Number(answer.missing) > 0) return fail(ITEM_CHANGED)
      if (Number(answer.changed) > 0) return fail(STALE)
      if (answer.over === true) return fail(TOO_MUCH)
      return fail(answer.last === true ? LAST_ITEM : SAVE_FAILED)
    }
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Whether the variant is still there: what a picked line that was not added tells apart (gone, or too much). */
async function variantExists(variantId: string): Promise<boolean> {
  const [row] = await database().select({ id: catalogVariants.id }).from(catalogVariants).where(eq(catalogVariants.id, variantId)).limit(1)
  return row !== undefined
}

/**
 * A line, added last, one of it: typed (`{ orderId, title, unitCents }`), or picked from the products
 * (`{ orderId, variantId }`), when it copies its title, collection and price from the variant and its product
 * as they are in the transaction. Either way it is the line's own from then on. Refused when the total would
 * pass what an order can hold (checked in the write itself), and a picked one whose variant is gone adds
 * nothing. On a paid order that is not cancelled it gets its build task in the same transaction.
 */
export async function addOrderItem(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('orders')
    const picked = typeof input === 'object' && input !== null && 'variantId' in input
    const data = picked ? pickedItemSchema.parse(input) : addItemSchema.parse(input)
    const shut = await closeFirst(data.orderId)
    if ('refusal' in shut) return fail(shut.refusal)
    const newId = crypto.randomUUID()
    const added = await writeClosedOrder(data.orderId, addLine({ id: newId, ...data }), shut.closed, [stepFollowsLines(data.orderId)])
    if (!added) return fail(CHANGED)
    if (added.length === 0) {
      if (!(await orderExists(data.orderId))) return fail(GONE)
      if ('variantId' in data && !(await variantExists(data.variantId))) return fail(PRODUCT_GONE)
      return fail(TOO_MUCH)
    }
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Everything a line has. Refused when the total would pass what an order can hold (checked in the write itself).
 * In the same transaction its state follows From stock, its open build task is retitled when the title or
 * quantity changed, and the build tasks are reconciled: turned From stock it loses its open task, turned back
 * it gets one.
 */
export async function updateOrderItem(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = updateItemSchema.parse(input)
    // Only for the order's id, to lock it: a line never moves to another order
    const order = await getBuildOrder({ itemId: data.id })
    if (!order) return fromRead(fail(ITEM_GONE))
    const shut = await closeFirst(order.id)
    if ('refusal' in shut) return fail(shut.refusal)
    const saved = await writeClosedOrder(order.id, saveLine(data), shut.closed, [stepFollowsLines(order.id)])
    if (!saved) return fail(CHANGED)
    if (saved.length === 0) {
      const [line] = await database().select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.id, data.id)).limit(1)
      return fail(line ? TOO_MUCH : ITEM_GONE)
    }
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Removes a line, and its open build task with it (a finished one stays, in the order's to-dos). One already
 * gone is fine. A paid order keeps at least one line: the count is in the delete itself.
 */
export async function removeOrderItem(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byId.parse(input)
    const order = await getBuildOrder({ itemId: data.id })
    if (!order) return fromRead(ok())
    if (order.paidDay !== null && order.items.length === 1) return fromRead(fail(LAST_ITEM))
    const shut = await closeFirst(order.id)
    if ('refusal' in shut) return fail(shut.refusal)
    const removing = await writeClosedOrder(order.id, removeLine(data.id), shut.closed, [stepFollowsLines(order.id)])
    if (!removing) return fail(CHANGED)
    const [removed] = removing
    // Not removed and still there: it had become the paid order's last line
    if (Number(removed?.gone) === 0 && (await getBuildOrder({ itemId: data.id }))) return fail(LAST_ITEM)
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Why this order cannot be marked paid, or null when it can. */
function payProblem(order: BuildOrder | null): string | null {
  if (!order) return GONE
  if (order.cancelled) return CANCELLED
  if (order.paidDay !== null) return ALREADY_PAID
  return order.items.length === 0 ? NO_ITEMS : null
}

/**
 * Marks an order paid by hand: the day (today or before) and how. It is due a lead time after that day, and
 * each line that has to be made gets a build task due then, owned by whoever build tasks go to, in the order's
 * project. The pay is one statement that takes the order only while it is not paid, so a second call pays
 * nothing; the build tasks are the reconcile's, in the same transaction.
 */
export async function markOrderPaid(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = paidSchema.parse(input)
    const order = await getBuildOrder({ orderId: data.id })
    const problem = payProblem(order)
    if (!order || problem) return fromRead(fail(problem ?? GONE))
    const dueDay = dueDayFor(data.paidDay, await getLeadTimeDays())
    const shut = await closeFirst(order.id)
    if ('refusal' in shut) return fail(shut.refusal)
    // The step then follows the lines: an old order paid with lines already started is in production, not placed, at once
    const paying = await writeClosedOrder(order.id, payOrder({ id: order.id, paidDay: data.paidDay, paidVia: data.paidVia, dueDay }), shut.closed, [stepFollowsLines(order.id)])
    if (!paying) return fail(CHANGED)
    const [answer] = paying
    // Not paid by this call: the order changed after it was read. It is read again to say how
    if (Number(answer?.paid) !== 1) return fail(payProblem(await getBuildOrder({ orderId: data.id })) ?? SAVE_FAILED)
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Why this order cannot be marked not paid after all, or null when it can (one not paid already is fine). */
function unpayRefusal(order: BuildOrder | null): string | null {
  if (!order) return GONE
  if (order.cancelled) return CANCELLED
  if (order.paidDay === null) return null
  if (stripeHolds(order)) return STRIPE_HOLDS_PAYMENT
  return unpayProblem(order.items)
}

/**
 * Not paid after all: clears the paid day, how and the due day, and the reconcile removes the open build tasks.
 * Only while nothing has started (unpayProblem) and Stripe holds none of its money (stripeHolds: what it took is
 * refunded in full first); both rules are in the write's own WHERE. After work has started the order is
 * cancelled instead.
 */
export async function markOrderUnpaid(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byId.parse(input)
    const order = await getBuildOrder({ orderId: data.id })
    const problem = unpayRefusal(order)
    if (!order || problem) return fromRead(fail(problem ?? GONE))
    if (order.paidDay === null) return fromRead(ok())
    if (await orderHasShipment(order.id)) return fromRead(fail(HAS_SHIPMENT))
    const unpaid = await writeOrder(order.id, unpayOrder(order.id))
    if (unpaid.length === 0) {
      const now = await getBuildOrder({ orderId: data.id })
      const refusal = unpayRefusal(now)
      if (refusal) return fail(refusal)
      // A label bought in the meantime: the write's own WHERE refused it
      if (now && now.paidDay !== null && (await orderHasShipment(order.id))) return fail(HAS_SHIPMENT)
      if (now?.paidDay !== null) return fail(SAVE_FAILED)
    }
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Why this order's due day cannot be set to this day, as the answer to give, or null when it can. */
function dueRefusal(order: BuildOrder | null, dueDay: Day): ActionResult<never> | null {
  if (!order) return fail(GONE)
  if (order.cancelled) return fail(CANCELLED)
  if (order.paidDay === null) return fail(NOT_PAID)
  const problem = dueDayProblem(order.paidDay, dueDay)
  return problem ? fail(CHECK, { dueDay: problem }) : null
}

/**
 * The due day of a paid order, set by hand: never before the day it was paid (dueDayProblem; the same rule is
 * in the write's own WHERE). Every open build task of the order moves to it in the same statement; a finished
 * one keeps the day it had.
 */
export async function setOrderDueDay(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = dueSchema.parse(input)
    const refused = dueRefusal(await getBuildOrder({ orderId: data.id }), data.dueDay)
    if (refused) return fromRead(refused)
    const [answer] = await writeOrder(data.id, setDueDay(data.id, data.dueDay))
    // Not saved: the order changed after it was read. It is read again to say how
    if (Number(answer?.saved) !== 1) return dueRefusal(await getBuildOrder({ orderId: data.id }), data.dueDay) ?? fail(SAVE_FAILED)
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Why this line cannot be set to this state, or null when it can: its order paid and not cancelled, and the state one the line takes. */
function stateRefusal(order: BuildOrder | null, itemId: string, state: ItemState): string | null {
  const item = order?.items.find((line) => line.id === itemId)
  if (!order || !item) return ITEM_GONE
  if (order.cancelled) return CANCELLED
  if (order.paidDay === null) return NOT_PAID
  return stateProblem(item, state)
}

/**
 * A line's state, set on the Schedule: to build, building, ready or delivered, on a paid order that is not
 * cancelled. A line from stock is only ready or delivered. Its build task follows in the same statement
 * (finished when the line is ready or delivered, reopened when it is not), behind the order's lock, and the
 * reconcile ends the transaction: a line with no task that now has to be made gets one, and one whose task was
 * reopened gets no second. The same checks are in the write's own WHERE.
 */
export async function setItemState(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = stateSchema.parse(input)
    // Only to word a refusal and to find the order to lock: a line never moves to another order
    const order = await getBuildOrder({ itemId: data.id })
    const refused = stateRefusal(order, data.id, data.state)
    if (!order || refused) return fromRead(fail(refused ?? ITEM_GONE))
    const [answer] = await writeOrder(order.id, setLineState(data.id, data.state), [stepFollowsLines(order.id)])
    // Not moved: the order or the line changed after it was read. It is read again to say how
    if (Number(answer?.moved) !== 1) return fail(stateRefusal(await getBuildOrder({ itemId: data.id }), data.id, data.state) ?? SAVE_FAILED)
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** The order as a step change reads it: only to word a refusal. */
async function readStep(orderId: string): Promise<{ delivery: Delivery; step: OrderStep; cancelled: boolean } | null> {
  const [row] = await database().select({ delivery: orders.delivery, step: orders.step, cancelledAt: orders.cancelledAt }).from(orders).where(eq(orders.id, orderId)).limit(1)
  return row ? { delivery: row.delivery, step: stepOf(row.delivery, row.step), cancelled: row.cancelledAt !== null } : null
}

/** Why this order cannot be set to this step, or null when it can: it is there, not cancelled, and its delivery has the step. */
function stepRefusal(order: Awaited<ReturnType<typeof readStep>>, step: OrderStep): string | null {
  if (!order) return GONE
  if (order.cancelled) return CANCELLED
  return stepProblem(order.delivery, step)
}

/**
 * The order's step, set by hand: forward or back, to any step its delivery has, paid or not. One transaction
 * behind the order's lock, as every order write is: the step, then on a paid order every line takes the state
 * the step means and its build task follows (ticked from built on, reopened before it), and the reconcile gives
 * a line set back to build the task it lacks. It changes nothing a customer pays, so the order's open Stripe
 * session is left alone. Already at the step is fine. No email is sent from here.
 */
export async function setOrderStep(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = stepSchema.parse(input)
    const order = await readStep(data.id)
    const refused = stepRefusal(order, data.step)
    if (!order || refused) return fromRead(fail(refused ?? GONE))
    const moved = await writeOrder(data.id, setStep(data.id, data.step), [stepFollowsLines(data.id)])
    if (moved.length === 0) {
      // Not moved: it was there already (fine), or the order changed after it was read. It is read again to say how
      const now = await readStep(data.id)
      const refusal = stepRefusal(now, data.step)
      if (refusal) return fail(refusal)
      if (now?.step !== data.step) return fail(SAVE_FAILED)
    }
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** What a cancel answers when the order holds a label that can still be given back (the final review's M4). */
const HAS_LABEL = 'This order has a label. Void it if it will not ship.'

/**
 * Cancels an order, paid or not, for good: there is no way back. The reconcile removes its open build tasks in
 * the same transaction; finished ones stay. One already cancelled is fine.
 *
 * A shipment never refuses a cancel (it does refuse not-paid and delete: the record of the label must stay, and a
 * cancelled order keeps it). But a label bought stays live at Shippo, and paid for, until someone voids it, so the
 * answer carries a `note` saying so when the order holds one or is buying one (orderHasLabel). Asked after the
 * write, and only then: the order is cancelled whatever that read says, and one that fails says nothing.
 * The cancelled order's Shipping card still offers Void label.
 */
export async function cancelOrder(input: unknown): Promise<ActionResult<{ note: string } | undefined>> {
  try {
    await requireSectionForAction('orders')
    const data = byId.parse(input)
    const order = await getBuildOrder({ orderId: data.id })
    if (!order) return fromRead(fail(GONE))
    if (order.cancelled) return fromRead(ok())
    const shut = await closeFirst(order.id)
    if ('refusal' in shut) return fail(shut.refusal)
    const cancelled = await writeClosedOrder(order.id, cancelOrderRow(order.id), shut.closed)
    if (!cancelled) return fail(CHANGED)
    // Taken by nothing: cancelled by another call (fine), or deleted
    if (cancelled.length === 0 && !(await orderExists(data.id))) return fail(GONE)
    const labelled = await orderHasLabel(order.id).catch(() => false)
    return labelled ? ok({ note: HAS_LABEL }) : ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Deletes an order that is not paid, with its project (and so the project's tasks and links), in one
 * transaction: the order first, since its project cannot go from under it. A paid order is cancelled instead;
 * one marked not paid after all can be deleted. Not while Stripe holds a payment for it (a bank payment
 * clearing, a payment that has taken nothing yet, or money not all refunded: stripeKeepsOrder; the same rule is in the write's WHERE): it is
 * cancelled instead, so a payment that lands later finds it. Paid in the meantime, nothing is deleted. The order's open
 * Stripe session is closed first, and the transaction takes the order's lock and carries the session's guard.
 */
export async function deleteOrder(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('orders')
    const data = byId.parse(input)
    const store = database()
    const read = () =>
      store
        .select({
          projectId: orders.projectId,
          paidDay: orders.paidDay,
          paymentPendingAt: orders.paymentPendingAt,
          stripePaymentWaiting,
          stripePaidCents: orders.stripePaidCents,
          refundedCents: orders.refundedCents,
        })
        .from(orders)
        .where(eq(orders.id, data.id))
        .limit(1)
    const [order] = await read()
    if (!order) return fromRead(fail(GONE))
    if (order.paidDay !== null) return fromRead(fail(PAID))
    if (stripeKeepsOrder(order)) return fromRead(fail(STRIPE_HOLDS_ORDER))
    // Before the Stripe session is closed: an order with a shipment is not deleted, so nothing of it is touched
    if (await orderHasShipment(data.id)) return fromRead(fail(HAS_SHIPMENT))
    const shut = await closeFirst(data.id)
    if ('refusal' in shut) return fail(shut.refusal)
    const answers = await sendClosedOrder(data.id, deleteOrderRows(data.id, order.projectId), shut.closed)
    if (!answers) return fail(CHANGED)
    const [deleted] = answers
    if (deleted.length === 0) {
      // Not deleted: paid, or Stripe took a payment, in the meantime; or it is gone
      const [still] = await read()
      if (!still) return fail(GONE)
      if (still.paidDay !== null) return fail(PAID)
      if (stripeKeepsOrder(still)) return fail(STRIPE_HOLDS_ORDER)
      return fail((await orderHasShipment(data.id)) ? HAS_SHIPMENT : SAVE_FAILED)
    }
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
