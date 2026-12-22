import { sql, type SQL } from 'drizzle-orm'
import { HELD_PREFIX, SENDING_PREFIX, SENDING_STALE_MS } from './marks'
import type { OfficeKind, Recorded } from './orderMail'

// The statements the sender writes. One each, so a claim is one atomic statement (Neon's HTTP driver has no
// session to hold a lock in).

/**
 * The claim: the row moves to `sending <time>` and comes back, only if it is waiting (queued with no mark, or held),
 * failed, or claimed longer ago than SENDING_STALE_MS. Of two callers at once exactly one gets a row back.
 */
export function claimStatement(id: string, now: Date): SQL {
  const stale = new Date(now.getTime() - SENDING_STALE_MS).toISOString()
  return sql`
    update order_emails set status = 'queued', error = ${SENDING_PREFIX + now.toISOString()}
    where id = ${id}
      and (
        status = 'failed'
        or (status = 'queued' and (error is null or left(error, ${HELD_PREFIX.length}) = ${HELD_PREFIX}))
        or (status = 'queued' and left(error, ${SENDING_PREFIX.length}) = ${SENDING_PREFIX} and substr(error, ${SENDING_PREFIX.length + 1})::timestamptz < ${stale}::timestamptz)
      )
    returning id, order_id, shipment_id, kind, to_email, error`
}

/** The outcome, written only while the row still holds THIS sender's claim (`mark`, the text its claim wrote). */
export function recordStatement(id: string, mark: string, recorded: Recorded): SQL {
  const claimed = sql`status = 'queued' and error = ${mark}`
  if (recorded.status === 'sent') {
    return sql`update order_emails set status = 'sent', resend_id = ${recorded.resendId}, sent_at = ${recorded.at.toISOString()}::timestamptz, error = null where id = ${id} and ${claimed}`
  }
  return sql`update order_emails set status = ${recorded.status}, error = ${recorded.error} where id = ${id} and ${claimed}`
}

/**
 * The row of an email the office asked for by hand, from an order's page: one statement.
 * - No row of this kind for the order yet: one is added, waiting, to the order's email address as it is now.
 * - `again` (the receipt, which can be sent again): the row it has is made new: a new id (so a new idempotency
 *   key, and the send is a new one), waiting, to the order's address now, its time now (so it leads the log).
 *   Not while it is being sent this minute (a live `sending` mark): that row is left alone.
 * - Otherwise the row it has stays as it is.
 * Nothing is written for an order that is gone or cancelled, that has no email address, or, for an email about a
 * step, that is not at that step now (a stale tab never says "ready for pickup" of an order moved back). The
 * step is read as the office reads it (stepOf, src/orders/steps.ts: a step the delivery does not have is the
 * delivery's own at the same place, or the one before); the two are held equal on a real database.
 * Answers one row: `found`, `has_email`, `cancelled`, `at_step`, `id` (the row added or made new, else null) and
 * `existing` (the id of the row it had before this statement, else null).
 */
export function queueOfficeEmail(input: { emailId: string; orderId: string; kind: OfficeKind; again: boolean; now: Date }): SQL {
  const stale = new Date(input.now.getTime() - SENDING_STALE_MS).toISOString()
  const sending = sql`(e.status = 'queued' and case when left(e.error, ${SENDING_PREFIX.length}) = ${SENDING_PREFIX} then substr(e.error, ${SENDING_PREFIX.length + 1})::timestamptz >= ${stale}::timestamptz else false end)`
  return sql`
    with o as (
      select id, btrim(customer_email) as email, cancelled_at is not null as cancelled,
        coalesce(case ${input.kind}::text
          when 'receipt' then true
          when 'in_production' then step = 'in_production'
          when 'built' then step = 'built' or (delivery = 'local_delivery' and step in ('shipped', 'ready_for_pickup'))
          when 'ready_for_pickup' then delivery = 'pickup' and step in ('ready_for_pickup', 'shipped')
          else false end, false) as at_step
      from orders where id = ${input.orderId}
    ), may as (
      select id, email from o where email <> '' and not cancelled and at_step
    ), renewed as (
      update order_emails e set id = ${input.emailId}, to_email = may.email, status = 'queued', error = null, resend_id = null, sent_at = null, created_at = now()
      from may
      where ${input.again}::boolean and e.order_id = may.id and e.kind = ${input.kind} and e.shipment_id is null and not ${sending}
      returning e.id
    ), added as (
      insert into order_emails (id, order_id, kind, to_email, status)
      select ${input.emailId}, may.id, ${input.kind}, may.email, 'queued' from may
      where not exists (select 1 from order_emails e where e.order_id = may.id and e.kind = ${input.kind} and e.shipment_id is null)
      on conflict do nothing
      returning id
    )
    select (select count(*) from o)::int as found, coalesce((select email <> '' from o), false) as has_email, coalesce((select cancelled from o), false) as cancelled,
      coalesce((select at_step from o), false) as at_step,
      coalesce((select id from renewed), (select id from added)) as id,
      (select e.id from order_emails e where e.order_id = ${input.orderId} and e.kind = ${input.kind} and e.shipment_id is null) as existing`
}

