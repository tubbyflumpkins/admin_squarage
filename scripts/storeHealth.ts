/**
 * The body of `scripts/check-store-health.ts`: the read-only questions about money with no order and mail never
 * sent, and the lines that answer them. Pure apart from the query text, which the entry runs. Every query
 * hands back order numbers, kinds, flags, days, amounts, counts, and of a checkout or a Stripe session only the last
 * six characters of its id (a checkout's id is its holder's bearer, as the storefront skill's log lines treat it):
 * never a whole id, a name, an email, an address, a phone, a token or an email's error text (storeHealth.test.ts
 * reads each select list). A person finds a checkout in Stripe's Dashboard by its day and amount.
 *
 * What is already shown elsewhere, and not built again here, only counted:
 * - a paying Stripe event that found no order (`no_order`): Settings, Payments ("… payments matched no order");
 * - `no_checkout`, `unreadable`, `unreadable_checkout`: each raised a to-do for the owner when it was recorded;
 * - an email's state: the Emails tab's Sent log and the order page's line ("Customer email failed").
 * What nothing showed before: a checkout Stripe never reported on (the webhook lost past Stripe's retries), a
 * completed checkout whose order is gone, a website order with no confirmation row, an email waiting for hours.
 */
import { STUDIO_TIME_ZONE } from '@/kit/days'
import { formatMoney } from '@/kit/money'
import { orderDigits } from '@/orders/order'

/** A checkout ended this long ago with no Stripe event about its session: the webhook never reached admin. */
export const SILENT_AFTER = '1 hour'
/** How far back a silent checkout is looked for: Stripe retries for three days, so older ones are long settled. */
export const SILENT_WITHIN = '30 days'
/** An email row still `queued` this long after it was made has not gone out. */
export const WAITING_AFTER = '1 hour'

/** The events that carry a payment, and the outcomes of one that made no order. */
const PAYING = `('checkout.session.completed', 'checkout.session.async_payment_succeeded')`
const NO_ORDER = `('no_order', 'no_checkout', 'unreadable', 'unreadable_checkout')`
const PAID = `('paid', 'paid_differs', 'already_paid')`
/** A day as the studio reads it. */
const dayOf = (column: string) => `to_char(${column} at time zone '${STUDIO_TIME_ZONE}', 'YYYY-MM-DD')`
/** Stripe's own total from the last shipping update when the row holds one (src/store/checkout.ts, StoredOffers), else the subtotal. */
const CHECKOUT_MONEY = `case when jsonb_typeof(c.offers -> 'totals' -> 'totalCents') = 'number' then (c.offers -> 'totals' ->> 'totalCents')::numeric::int else c.subtotal_cents end as cents,
      coalesce(jsonb_typeof(c.offers -> 'totals' -> 'totalCents') = 'number', false) as total`
const CHECKOUT_ENDS = `right(c.id, 6) as checkout_end, right(c.stripe_session_id, 6) as session_end`

export const HEALTH_QUERIES = {
  stranded: `select ${CHECKOUT_ENDS}, ${dayOf('coalesce(c.completed_at, c.created_at)')} as day, ${CHECKOUT_MONEY} from checkouts c
    where c.status = 'completed' and (c.order_id is null or not exists (select 1 from orders o where o.id = c.order_id))
    order by c.completed_at, c.id`,
  // Dated by the session's expiry (admin sets it on the session, src/store/start.ts), never the row's created_at: a
  // checkout row is reused for a later visit's session, days after it was made
  silent: `select ${CHECKOUT_ENDS}, ${dayOf('c.expires_at')} as day, ${CHECKOUT_MONEY} from checkouts c
    where c.status = 'open' and c.stripe_session_id is not null
      and c.expires_at < now() - interval '${SILENT_AFTER}' and c.expires_at > now() - interval '${SILENT_WITHIN}'
      and not exists (select 1 from stripe_events e where e.object_id = c.stripe_session_id)
    order by c.expires_at, c.id`,
  unmatched: `select right(e.object_id, 6) as session_end, ${dayOf('min(e.created_at)')} as day, min(e.outcome) as outcome from stripe_events e
    where e.type in ${PAYING} and e.outcome in ${NO_ORDER}
      and not exists (select 1 from stripe_events p where p.object_id = e.object_id and p.outcome in ${PAID})
    group by e.object_id order by min(e.created_at)`,
  noConfirmation: `select o.number from orders o
    where o.checkout_id is not null and o.customer_email <> ''
      and not exists (select 1 from order_emails m where m.order_id = o.id and m.kind = 'confirmation')
    order by o.number`,
  failedConfirmation: `select o.number, (m.error like 'Not sent:%') as on_purpose from order_emails m join orders o on o.id = m.order_id
    where m.kind = 'confirmation' and m.status = 'failed'
    order by o.number`,
  stuck: `select o.number, m.kind, m.id, (m.error like 'Held:%') as held, floor(extract(epoch from now() - m.created_at) / 3600)::int as hours
    from order_emails m join orders o on o.id = m.order_id
    where m.status = 'queued' and m.created_at < now() - interval '${WAITING_AFTER}'
    order by m.created_at, m.id`,
} as const

/** A checkout as the check names it: the ends of its id and its session's, the day, the amount (`total`: Stripe's total, else the subtotal only). */
export type CheckoutRow = { checkoutEnd: string; sessionEnd: string | null; day: string; cents: number; total: boolean }

export type HealthRows = {
  stranded: CheckoutRow[]
  silent: CheckoutRow[]
  unmatched: Array<{ sessionEnd: string; day: string; outcome: string }>
  noConfirmation: Array<{ number: number }>
  failedConfirmation: Array<{ number: number; onPurpose: boolean }>
  stuck: Array<{ number: number; kind: string; emailId: string; held: boolean; hours: number }>
}

const MAX_SHOWN = 10
const listed = (items: readonly string[], between: string) => (items.length > MAX_SHOWN ? `${items.slice(0, MAX_SHOWN).join(between)} and ${items.length - MAX_SHOWN} more` : items.join(between))
/** Items that hold commas of their own (a checkout's words) are kept apart by semicolons. */
const line = (words: string, items: readonly string[], between = ', ') => `${words}: ${items.length}${items.length > 0 ? ` (${listed(items, between)})` : ''}`
const no = (n: number) => `#${orderDigits(n)}`
const checkoutWords = (r: CheckoutRow) =>
  `checkout …${r.checkoutEnd}, session ${r.sessionEnd === null ? 'none' : `…${r.sessionEnd}`}, ${r.day}, ${formatMoney(r.cents, { cents: 'always' })}${r.total ? '' : ' before shipping and tax'}`

/** Whether anything found asks for a person's look (a confirmation not sent on purpose does not). */
export function healthNeedsLook(rows: HealthRows): boolean {
  return (
    rows.stranded.length + rows.silent.length + rows.unmatched.length + rows.noConfirmation.length + rows.stuck.length > 0 ||
    rows.failedConfirmation.some((f) => !f.onPurpose)
  )
}

export function healthLines(rows: HealthRows): string[] {
  const failed = rows.failedConfirmation.filter((f) => !f.onPurpose).map((f) => no(f.number))
  const onPurpose = rows.failedConfirmation.filter((f) => f.onPurpose).map((f) => no(f.number))
  const waiting = rows.stuck.filter((s) => !s.held).map((s) => `${no(s.number)} ${s.kind}, ${s.hours} h, ${s.emailId}`)
  const held = rows.stuck.filter((s) => s.held).map((s) => `${no(s.number)} ${s.kind}, ${s.hours} h, ${s.emailId}`)
  const lines = [
    'Money:',
    `  ${line('Completed checkouts whose order is gone', rows.stranded.map(checkoutWords), '; ')}`,
    `  ${line('Checkouts Stripe never reported on', rows.silent.map(checkoutWords), '; ')}`,
    `    (ended more than ${SILENT_AFTER} ago, within ${SILENT_WITHIN}, with no Stripe event for their session; the day shown is the day its session ended: find each in Stripe's Dashboard, Payments, by that day and its amount; a paid one needs its event resent)`,
    `  ${line('Stripe payments recorded with no order', rows.unmatched.map((r) => `session …${r.sessionEnd}, ${r.day}, ${r.outcome}`), '; ')}`,
    '    (no_order is counted on Settings, Payments; the others raised a to-do when they came)',
    'Mail:',
    `  ${line('Website orders with no confirmation queued', rows.noConfirmation.map((r) => no(r.number)))}`,
    `  ${line('Confirmations that failed', failed)}`,
    `  ${line('Confirmations not sent on purpose (cancelled or refunded first)', onPurpose)}`,
    `  ${line(`Emails waiting more than an hour`, waiting)}`,
  ]
  if (held.length > 0) lines.push(`  ${line('Emails held by the mail guard more than an hour', held)}`, '    (held means this server is not production for mail: they send only from Production)')
  const mail = rows.noConfirmation.length > 0 || failed.length > 0 || rows.stuck.length > 0
  if (!healthNeedsLook(rows)) lines.push('Nothing needs a look.')
  else lines.push(mail ? 'Something needs a look. A waiting or failed email is sent again from the Emails tab (Send now, Send again).' : 'Something needs a look (above).')
  return lines
}
