import { sql, type SQL } from 'drizzle-orm'
import { HELD_PREFIX } from '@/mail/marks'
import { lockOrder, lockOrderOfShipment, orderOfShipment, stepAfterShipment, stepAfterUndelivered, stepAfterUnshipment, stepRankFor } from '@/orders/statements'
import type { StoredShipTo } from './labels'

// The SQL of shipping an order, one function for each write. Pure (no database, no Shippo): the Neon HTTP driver has
// no interactive transaction, so a write that must not race is a batch (one transaction) whose first statement
// locks the order's row, and a write that must be one decision is one statement. The order's row lock is the same
// one every order write takes (lockOrder), so a label bought and an order saved wait for each other.
//
// THE ORDER'S STEP FOLLOWS ITS SHIPMENTS (the orders skill, "The step"): every batch that makes a shipment live, moves
// one, or takes one back ends with the orders' own statement, stepAfterShipment (forward only) or stepAfterUnshipment
// (back to Built only when no live shipment is left), behind the order's lock and ALWAYS LAST, so the answers the
// actions read by position never shift. A new write of `shipments` adds it the same way. A row that is `buying`,
// `voided` or released is not live, so an attempt that made no label, a partial void and a refused refund move nothing.

/**
 * Refunded in full: Stripe took money and gave all of it back. THE one rule: the buy, the eligibility read, the card's read, the by-hand add and the Shipping page all use this (the alias of orders is `o`).
 * Not when the order is paid another way (cash, a transfer): that Stripe payment was a stray one given back, the order is still paid, and it still ships (strayStripe, src/orders/customer.ts: the customer's page and the emails read it the same).
 */

/** An order a label can be bought for: paid, not cancelled, not refunded in full (a part refund can still be shipped: the office decides), a carrier delivery. */
export const refundedInFull = sql`(o.stripe_paid_cents is not null and o.stripe_paid_cents > 0 and coalesce(o.refunded_cents, 0) >= o.stripe_paid_cents and not (o.paid_day is not null and o.paid_via is not null and o.paid_via <> 'stripe'))`

export const buyable = sql`o.paid_day is not null and o.cancelled_at is null and o.delivery = 'shipping' and not ${refundedInFull}`

/**
 * The order has not left, by its own step: an order set to Shipped or Delivered by hand has no shipment row
 * ("No tracking"), and is not waiting to ship. Read as its delivery reads the step (stepRankFor: a local delivery
 * has no Shipped). For the Shipping page's "Waiting to ship".
 */
export const notSentYet = sql`${stepRankFor(sql`o.delivery`, sql`o.step`)} < 3`

/** A label bought, or being bought, less than this long ago holds the turn too: a stale tab or a double press a few seconds later must not buy the same label again. */
export const COOLDOWN_SECONDS = 60

/**
 * THE BUY RULE'S FIRST STEP, before Shippo is called: a `buying` row for the order, written only if the order has no
 * other `buying` one and no live shipment made in the last COOLDOWN_SECONDS. Two statements in one transaction: the
 * order's row locked (so a second press, tab or user waits here and then reads what the first committed), then the
 * insert whose `not exists` is that read. `known` is the number of live shipments the page showed: if the order has another count now (a label bought in another tab, a void), nothing is written, so a second label is only ever a deliberate one. The answer of the second statement has a row only for the press that took the turn.
 */
/** The address the press compared with Shippo's shipment, tested again inside the insert (after the lock), so an address change that lands in between (the Customer card, another tab) buys nothing. */
export type ExpectedTo = { name: string; street1: string; street2: string; city: string; state: string; zip: string }

/**
 * Every character JavaScript's `String.trim()` strips (white space and line ends), as one text. Postgres' `btrim` strips spaces alone unless it is told
 * which characters, and the address the press compares was trimmed by JavaScript (zod's `.trim()`): a stored value ending in a tab, a line end or a
 * non-breaking space would never equal itself, and every buy would answer "The address changed." A test holds this list equal to what `trim()` strips.
 */
export const JS_TRIM = '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff'

/** SQL: the order's address as it is now equals `to` (trimmed, exact; the state upper-cased), the name being `ship_to.name` else the customer's. */
export function addressIs(to: ExpectedTo): SQL {
  // Trimmed text compared EXACTLY (no case folding on either side: the database's lower() and JavaScript's toLowerCase() can differ on a non-ASCII street and would refuse an honest buy for ever); the state alone is upper-cased, and a state is two ASCII letters
  const trimmed = (column: SQL) => sql`btrim(coalesce(${column}, ''), ${JS_TRIM})`
  const same = (column: SQL, want: string) => sql`${trimmed(column)} = ${want.trim()}`
  const state = (column: SQL, want: string) => sql`upper(${trimmed(column)}) = ${want.trim().toUpperCase()}`
  return sql`${same(sql`coalesce(nullif(${trimmed(sql`o.ship_to ->> 'name'`)}, ''), o.customer_name)`, to.name)}
    and ${same(sql`o.ship_to #>> '{address,line1}'`, to.street1)} and ${same(sql`o.ship_to #>> '{address,line2}'`, to.street2)}
    and ${same(sql`o.ship_to #>> '{address,city}'`, to.city)} and ${state(sql`o.ship_to #>> '{address,state}'`, to.state)} and ${same(sql`o.ship_to #>> '{address,postal_code}'`, to.zip)}`
}

export function beginBuying(input: { id: string; orderId: string; carrier: string; service: string; known: number; to: ExpectedTo }): [SQL, SQL] {
  return [
    lockOrder(input.orderId),
    sql`
      insert into shipments (id, order_id, carrier, service, status, created_at, updated_at)
      select ${input.id}, o.id, ${input.carrier}, ${input.service}, 'buying', now(), now()
      from orders o
      where o.id = ${input.orderId} and ${buyable}
        and not exists (select 1 from shipments s where s.order_id = o.id and s.status = 'buying')
        and not exists (select 1 from shipments s where s.order_id = o.id and s.status <> 'voided' and s.created_at > now() - make_interval(secs => ${COOLDOWN_SECONDS}))
        and (select count(*) from shipments s where s.order_id = o.id and s.status not in ('voided', 'buying')) = ${input.known}::int
        and ${addressIs(input.to)}
      returning id`,
  ]
}

/** A purchase Shippo has plainly not made: the row goes. Only while it is still `buying`. */
export function releaseBuying(id: string): SQL {
  return sql`delete from shipments where id = ${id} and status = 'buying' returning id`
}

/** Shippo holds the purchase and has not finished it: its transaction id is kept on the row, which stays `buying`. */
export function keepPending(id: string, transactionId: string): SQL {
  return sql`update shipments set shippo_transaction_id = ${transactionId}, updated_at = now() where id = ${id} and status = 'buying' and shippo_transaction_id is null returning id`
}

export type Bought = {
  id: string
  carrier: string | null
  service: string | null
  trackingNumber: string | null
  trackingUrl: string | null
  /** shipments.label_url as encodeLabels writes it */
  labelUrl: string | null
  transactionId: string
  costCents: number | null
  /** The new `shipped` email row's id, or null to queue none */
  emailId: string | null
  /** Shippo says the label was given back already: the row is a record of money that went and came back, `voided`, and no email is queued */
  voided?: boolean
}

/**
 * The purchase made: the row becomes `shipped` (the label is bought, so the order is shipped), with what Shippo
 * charged, and, when asked, the shipped email row is queued in the SAME statement (nothing is sent here). Only while
 * the row is still `buying`, so a second completion (a later "Check again") changes nothing. Answers `done` rows and `queued` rows.
 */
export function completeBought(input: Bought): SQL {
  return sql`
    with done as (
      update shipments set status = ${input.voided ? 'voided' : 'shipped'}, carrier = coalesce(${input.carrier}::text, carrier), service = coalesce(${input.service}::text, service),
        tracking_number = ${input.trackingNumber}::text, tracking_url = ${input.trackingUrl}::text, label_url = ${input.labelUrl}::text,
        shippo_transaction_id = ${input.transactionId}, cost_cents = ${input.costCents}::int, shipped_at = now(), updated_at = now()
      where id = ${input.id} and status = 'buying'
      returning id, order_id
    ), queued as (
      insert into order_emails (id, order_id, shipment_id, kind, to_email, status)
      select ${input.emailId}::text, d.order_id, d.id, 'shipped', o.customer_email, 'queued'
      from done d join orders o on o.id = d.order_id
      where ${input.emailId}::text is not null and ${!input.voided}::boolean and o.customer_email <> ''
      on conflict do nothing
      returning id
    )
    select (select count(*) from done)::int as done, (select count(*) from queued)::int as queued`
}

/** The shipped email row for a shipment, queued if it has none (never for a shipment that is voided or still being bought, or an order with no email). */
export function queueShippedEmail(emailId: string, shipmentId: string): SQL {
  return sql`
    insert into order_emails (id, order_id, shipment_id, kind, to_email, status)
    select ${emailId}, s.order_id, s.id, 'shipped', o.customer_email, 'queued'
    from shipments s join orders o on o.id = s.order_id
    where s.id = ${shipmentId} and s.status not in ('buying', 'voided') and o.customer_email <> ''
    on conflict do nothing
    returning id`
}

/** The shipped email row of a shipment, if one exists. */
export function shippedEmailOf(shipmentId: string): SQL {
  return sql`select id, status, error from order_emails where shipment_id = ${shipmentId} and kind = 'shipped' limit 1`
}

/**
 * The label given back (Shippo accepted the refund): the shipment is `voided` (and the day the refund was asked is written in the same statement, `labelUrl`), and its shipped email, if it still waits (not sent, not being sent), is
 * ended with its reason. Only a live shipment. One transaction: the order's row locked first.
 */
export function voidShipment(orderId: string, id: string, labelUrl: string | null = null): [SQL, SQL, SQL, SQL] {
  return [
    lockOrder(orderId),
    sql`update shipments set status = 'voided', label_url = coalesce(${labelUrl}::text, label_url), updated_at = now() where id = ${id} and order_id = ${orderId} and status not in ('voided', 'buying') returning id`,
    sql`
      update order_emails set status = 'failed', error = 'Not sent: the label was voided.'
      where shipment_id = ${id} and kind = 'shipped' and status = 'queued' and (error is null or left(error, ${HELD_PREFIX.length}) = ${HELD_PREFIX})`,
    stepAfterUnshipment(orderId),
  ]
}

/** Marked delivered by hand: any live shipment. */
export function deliverShipment(id: string): SQL {
  return sql`
    update shipments set status = 'delivered', delivered_at = coalesce(delivered_at, now()), updated_at = now()
    where id = ${id} and status not in ('voided', 'buying') returning id`
}

/**
 * "Undo delivered" on a shipment marked delivered by a wrong press of Mark delivered: back to `to`, its delivered day cleared. `to` is `shipped`, or where
 * the carrier says the parcel is when the action could ask (on its way, returned, failed), so a row that was on its way is not set back a step. Only a
 * delivered row that has a Shippo transaction or a tracking number (a label, or tracking added by hand); a local delivery or pickup done has neither and
 * has its own Undo (removeHandShipment). A carrier's later word may deliver it again (trackShipment). One transaction: the order's row locked first, as
 * its neighbours do; the row's answer at index 1; then, last, the order's step goes back with it (stepAfterUndelivered: a delivered order whose shipment
 * is out again, whichever of the four it went back to, is Shipped again).
 */
export function undoDelivered(orderId: string, id: string, to: 'shipped' | 'in_transit' | 'returned' | 'failure' = 'shipped'): [SQL, SQL, SQL] {
  return [
    lockOrder(orderId),
    sql`update shipments set status = ${to}, delivered_at = null, updated_at = now() where id = ${id} and order_id = ${orderId} and status = 'delivered' and (shippo_transaction_id is not null or tracking_number is not null) returning id`,
    stepAfterUndelivered(orderId),
  ]
}

/** The carrier's tracking said more: a live shipment that is not already delivered moves to the status (and the day, when delivered). */
export function trackShipment(id: string, status: string, deliveredAt: Date | null): SQL {
  return sql`
    update shipments set status = ${status}, delivered_at = case when ${status} = 'delivered' then coalesce(delivered_at, ${deliveredAt?.toISOString() ?? null}::timestamptz, now()) else delivered_at end, updated_at = now()
    where id = ${id} and status not in ('voided', 'buying', 'delivered') returning id`
}

/** Tracking added by hand (freight, a label bought elsewhere): a `shipped` row with no label and no cost, and the email row when asked. Only for a paid carrier delivery. */
export function addByHand(input: { id: string; orderId: string; carrier: string; trackingNumber: string; trackingUrl: string | null; emailId: string | null }): SQL {
  return sql`
    with added as (
      insert into shipments (id, order_id, carrier, tracking_number, tracking_url, status, shipped_at, created_at, updated_at)
      select ${input.id}, o.id, ${input.carrier}, ${input.trackingNumber}, ${input.trackingUrl}::text, 'shipped', now(), now(), now()
      from orders o where o.id = ${input.orderId} and ${buyable}
        and not exists (select 1 from shipments s where s.order_id = o.id and s.status <> 'voided' and s.tracking_number = ${input.trackingNumber})
      returning id, order_id
    ), queued as (
      insert into order_emails (id, order_id, shipment_id, kind, to_email, status)
      select ${input.emailId}::text, a.order_id, a.id, 'shipped', o.customer_email, 'queued'
      from added a join orders o on o.id = a.order_id
      where ${input.emailId}::text is not null and o.customer_email <> ''
      on conflict do nothing
      returning id
    )
    select (select count(*) from added)::int as added, (select count(*) from queued)::int as queued`
}

/**
 * A local delivery or a pickup, done: one `delivered` row (no label, no carrier, the service named), only for a paid order of that delivery that has no
 * live shipment yet. No email in this version.
 */
export function handOff(input: { id: string; orderId: string; delivery: 'local_delivery' | 'pickup'; service: string }): SQL {
  return sql`
    insert into shipments (id, order_id, service, status, shipped_at, delivered_at, created_at, updated_at)
    select ${input.id}, o.id, ${input.service}, 'delivered', now(), now(), now(), now()
    from orders o
    where o.id = ${input.orderId} and o.paid_day is not null and o.cancelled_at is null and o.delivery = ${input.delivery}
      and not exists (select 1 from shipments s where s.order_id = o.id and s.status not in ('voided', 'buying'))
    returning id`
}

/**
 * The address as data and as text, together (`ship_to` and `address`). The phone stays; the name and address are replaced; a paid order's `ship_to`
 * carries `changedAt`, which the card shows as "Changed after payment". One statement, so the two can never disagree.
 */
export function changeAddress(input: { orderId: string; name: string; address: StoredShipTo['address']; text: string; at: Date }): SQL {
  return sql`
    update orders set
      ship_to = coalesce(ship_to, '{}'::jsonb) || jsonb_build_object('name', ${input.name}::text, 'address', ${JSON.stringify(input.address)}::jsonb)
        || case when paid_day is not null then jsonb_build_object('changedAt', ${input.at.toISOString()}::text) else '{}'::jsonb end,
      address = ${input.text}, updated_at = now()
    where id = ${input.orderId} and cancelled_at is null
    returning id`
}

/**
 * Which labels of a shipment have been given back so far, remembered in the stored labels (a partial void). Only a LIVE shipment: a late answer from a
 * second void, pressed in another tab, must not write its shorter list over the record of the void that finished. `voided` is for the one voided row
 * that still has something to give back (a released attempt whose label turned up in Shippo): then only a voided row.
 */
export function rememberRefunded(id: string, labelUrl: string, voided = false): SQL {
  return voided
    ? sql`update shipments set label_url = ${labelUrl}, updated_at = now() where id = ${id} and status = 'voided' returning id`
    : sql`update shipments set label_url = ${labelUrl}, updated_at = now() where id = ${id} and status not in ('buying', 'voided') returning id`
}

/**
 * What a fresh read of Shippo's own list added to a shipment's labels (a purchase saved with fewer labels than boxes). Compare and set: written only
 * while the stored labels are still what this press read (`was`), so a void or a refund check written in between is never undone. Never a row still being bought.
 */
export function rememberLabels(id: string, labelUrl: string, was: string | null): SQL {
  return sql`update shipments set label_url = ${labelUrl}, updated_at = now() where id = ${id} and status <> 'buying' and label_url is not distinct from ${was}::text returning id`
}

/**
 * "Remove tracking" / "Undo delivered": a shipment with no Shippo label is set to `voided` (a kept record, never deleted: its email record would go with it), and a
 * shipped email that still waits is ended as a void ends it. Never a row with a transaction or label, never one being bought.
 */
export function removeHandShipment(orderId: string, id: string): [SQL, SQL, SQL, SQL] {
  return [
    lockOrder(orderId),
    sql`update shipments set status = 'voided', updated_at = now() where id = ${id} and order_id = ${orderId} and shippo_transaction_id is null and label_url is null and status not in ('voided', 'buying') returning id`,
    sql`
      update order_emails set status = 'failed', error = 'Not sent: the tracking was removed.'
      where shipment_id = ${id} and kind = 'shipped' and status = 'queued' and (error is null or left(error, ${HELD_PREFIX.length}) = ${HELD_PREFIX})
        and exists (select 1 from shipments s where s.id = ${id} and s.status = 'voided')`,
    stepAfterUnshipment(orderId),
  ]
}

/**
 * The OWNER's release of a `buying` row Shippo has no record of (or holds in a state we do not know): the row is KEPT, as `voided`, with the transaction id if
 * there is one and a mark in its stored labels (who, when, Shippo's word). Never shown or announced to the customer; the order waits again. Only while `buying`;
 * answers a row only when this statement changed it.
 */
export function keepReleased(id: string, transactionId: string | null, labelUrl: string): SQL {
  return sql`update shipments set status = 'voided', shippo_transaction_id = coalesce(shippo_transaction_id, ${transactionId}::text), label_url = ${labelUrl}, updated_at = now() where id = ${id} and status = 'buying' returning id`
}

/** A label turned up in Shippo for a released attempt: its labels and ids are written into the stored labels, and its cost, carrier, service and tracking like any recovered label (money that left has its amount on the record); the row stays `voided`. */
export function recordFound(id: string, labelUrl: string, transactionId: string, facts: { costCents: number | null; carrier: string | null; service: string | null; trackingNumber: string | null; trackingUrl: string | null }): SQL {
  return sql`update shipments set label_url = ${labelUrl}, shippo_transaction_id = coalesce(shippo_transaction_id, ${transactionId}),
    cost_cents = ${facts.costCents}::int, carrier = coalesce(${facts.carrier}::text, carrier), service = coalesce(${facts.service}::text, service), tracking_number = ${facts.trackingNumber}::text, tracking_url = ${facts.trackingUrl}::text, updated_at = now() where id = ${id} and status = 'voided' and label_url like '%"released"%' returning id`
}

/** Shippo says every refund of a voided shipment is final: remembered in the stored labels (a voided shipment only). */
export function rememberSettled(id: string, labelUrl: string): SQL {
  return sql`update shipments set label_url = ${labelUrl}, updated_at = now() where id = ${id} and status = 'voided' returning id`
}

/** Tracking by hand behind the order's row lock, as a buy is: two presses at once make one row and one email (the second finds the first's row and is refused). */
export function addByHandBatch(input: Parameters<typeof addByHand>[0]): [SQL, SQL, SQL] {
  return [lockOrder(input.orderId), addByHand(input), stepAfterShipment(input.orderId)]
}

/**
 * A write of one shipment that knows only the shipment (completeBought, trackShipment, deliverShipment), as a batch:
 * its order's row locked, the write, then the order's step following its shipments. The write's own answer is at
 * index 1, always.
 */
export function withOrderStep(shipmentId: string, write: SQL): [SQL, SQL, SQL] {
  return [lockOrderOfShipment(shipmentId), write, stepAfterShipment(orderOfShipment(shipmentId))]
}

/**
 * The hand-off behind the order's row lock, as a buy and tracking by hand are: of two presses at once the second finds the first's row and writes
 * nothing. The row's answer is at index 1; then, last, the order's step follows (delivered, or picked up).
 */
export function handOffBatch(input: Parameters<typeof handOff>[0]): [SQL, SQL, SQL] {
  return [lockOrder(input.orderId), handOff(input), stepAfterShipment(input.orderId)]
}
