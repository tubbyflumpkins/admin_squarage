import { sql, type SQL } from 'drizzle-orm'
import { HELD_PREFIX, SENDING_PREFIX, SENDING_STALE_MS } from './marks'
import type { Recorded } from './orderMail'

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
