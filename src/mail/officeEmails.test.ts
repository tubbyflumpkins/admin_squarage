import { PgDialect } from 'drizzle-orm/pg-core'
import { ORDER_EMAIL_KINDS } from '@/db/schema'
import { EMAIL_KINDS, OFFICE_KINDS, buildOrderEmail, emailKindOf, sendOrderEmail, type EmailRow, type MailDeps, type OrderFacts } from './orderMail'
import { queueOfficeEmail } from './orderMailStatements'
import { sendAnswer } from './outcome'
import type { MailMessage } from './send'
import { sampleEmail, TEMPLATE_NAMES, TEMPLATES } from './samples'
import { KIND_WORDS, emailLine } from './states'

// The emails the office sends by hand from an order's page: how each is built from the order, and how its row is queued.

const SITE = 'https://www.squarage.test'
const facts = (over: Partial<OrderFacts> = {}): OrderFacts => ({
  number: 102,
  customerName: 'Buyer Test',
  delivery: 'shipping',
  shippingCents: 4_000,
  taxCents: 1_000,
  discountCents: 0,
  shippingService: 'Standard',
  address: '1 Test St\nLos Angeles, CA 90012',
  shipToName: 'Buyer Test',
  statusToken: 'TOKENTOKEN',
  cancelled: false,
  paidCents: null,
  refundedCents: null,
  paidDay: '2026-12-05',
  paidVia: 'cash',
  lines: [{ title: 'Shelf', quantity: 2, unitCents: 25_000 }],
  frozen: null,
  shipment: null,
  ...over,
})
const built = (kind: EmailRow['kind'], over: Partial<OrderFacts> = {}, textNumber: string | null = null) => {
  const made = buildOrderEmail(kind, facts(over), SITE, textNumber)
  if ('problem' in made) throw new Error(made.problem)
  return made.email
}

test('the kinds are the schema\'s, and the office\'s four are among them', () => {
  expect([...EMAIL_KINDS]).toEqual([...ORDER_EMAIL_KINDS])
  expect([...OFFICE_KINDS]).toEqual(['in_production', 'built', 'ready_for_pickup', 'receipt'])
  for (const kind of EMAIL_KINDS) expect(emailKindOf(kind)).toBe(kind)
  for (const value of ['welcome', '', null, 7]) expect(emailKindOf(value)).toBeNull()
  // every kind fits the column (varchar(20))
  for (const kind of EMAIL_KINDS) expect(kind.length).toBeLessThanOrEqual(20)
})

test('in production and built are built from the order: its number, the first name, its page', () => {
  const started = built('in_production')
  expect(started.subject).toBe('Your Squarage order #0102 is in production')
  expect(started.text).toContain('Hi Buyer,')
  expect(started.text).toContain(`View your order: ${SITE}/order/TOKENTOKEN`)
  expect(built('built').text).toContain('You will get the tracking when it ships.')
  expect(built('built', { delivery: 'pickup' }).text).toContain('We will write soon to arrange the handover.')
  expect(built('built', { delivery: 'local_delivery' }).text).toContain('We will write soon to arrange the handover.')
})

test('ready for pickup names the studio\'s number only when one is set, and is never built for an order that is not a pickup', () => {
  expect(built('ready_for_pickup', { delivery: 'pickup' }, '(310) 555-0100').text).toContain('Reply to this email or text us at (310) 555-0100 to pick a time.')
  expect(built('ready_for_pickup', { delivery: 'pickup' }).text).toContain('Reply to this email to pick a time.')
  for (const delivery of ['shipping', 'local_delivery'] as const) {
    expect(buildOrderEmail('ready_for_pickup', facts({ delivery }), SITE, '(310) 555-0100')).toEqual({ problem: 'Not sent: the order is not a pickup.' })
  }
  // no customer's address is in it
  expect(built('ready_for_pickup', { delivery: 'pickup' }).html).not.toContain('1 Test St')
})

test('the receipt: paid by hand, it says the day and how, and the total is the lines, shipping and tax', () => {
  const mail = built('receipt')
  expect(mail.subject).toBe('Your Squarage receipt, order #0102')
  for (const part of ['Shelf (Quantity 2) $500.00', 'Subtotal: $500.00', 'Shipping (Standard): $40.00', 'Tax: $10.00', 'Total: $550.00', 'Paid Dec 5, 2026 in cash.']) expect(mail.text).toContain(part)
})

test('the receipt: paid by Stripe, the total is what Stripe took, said as paid online; a part refund has its line, a full one never reaches here', () => {
  const stripe = built('receipt', { paidVia: 'stripe', paidCents: 55_100 })
  expect(stripe.text).toContain('Total: $551.00')
  expect(stripe.text).toContain('Paid Dec 5, 2026 online.')
  expect(stripe.text).not.toContain('Stripe')
  expect(built('receipt', { paidVia: 'stripe', paidCents: 55_000, refundedCents: 5_000 }).text).toContain('Refunded $50.00.')
  expect(buildOrderEmail('receipt', facts({ paidVia: 'stripe', paidCents: 55_000, refundedCents: 55_000 }), SITE)).toEqual({ problem: 'Not sent: the order was refunded in full.' })
})

test('the receipt of an order not paid says what is due; how it was paid is never guessed from an old row', () => {
  const mail = built('receipt', { paidDay: null, paidVia: null })
  expect(mail.text).toContain('Not paid yet. Total due $550.00.')
  expect(mail.text).toContain('Total due: $550.00')
  // facts read by older code carry no paid day at all: unpaid, never "Paid"
  const old = Object.fromEntries(Object.entries(facts()).filter(([key]) => key !== 'paidDay' && key !== 'paidVia')) as OrderFacts
  const made = buildOrderEmail('receipt', old, SITE)
  expect('email' in made && made.email.text).toContain('Not paid yet.')
})

test.each(['in_production', 'built', 'receipt'] as const)('%s is not built for a cancelled order, one with no page, or with no site set', (kind) => {
  expect(buildOrderEmail(kind, facts({ cancelled: true }), SITE)).toEqual({ problem: 'Not sent: the order was cancelled.' })
  expect(buildOrderEmail(kind, facts({ statusToken: null }), SITE)).toEqual({ problem: 'Not sent: the order has no page to link to.' })
  expect(buildOrderEmail(kind, facts(), null)).toEqual({ problem: expect.stringContaining('STORE_SITE_URL') })
})

test('a kind this code does not know is never sent: the row says so', async () => {
  expect(buildOrderEmail(null, facts(), SITE)).toEqual({ problem: 'Not sent: this kind of email is not known here.' })
})

test('the sender hands the studio\'s number to the email, and sends a hand-queued row like any other: its own key, the row\'s address', async () => {
  const row: EmailRow = { id: 'row9', orderId: 'o1', shipmentId: null, kind: 'ready_for_pickup', toEmail: 'buyer@squarage.test', mark: 'sending 2026-12-17T12:00:00.000Z' }
  const messages: MailMessage[] = []
  const recorded: unknown[] = []
  const deps: MailDeps = {
    store: { claim: async () => row, load: async () => facts({ delivery: 'pickup' }), record: async (_id, _mark, outcome) => void recorded.push(outcome) },
    sendMail: async (message) => {
      messages.push(message)
      return { kind: 'sent', id: 're_1' }
    },
    siteUrl: SITE,
    configured: () => true,
    now: () => new Date('2026-12-17T12:00:00Z'),
    textNumber: '(310) 555-0100',
  }
  expect(await sendOrderEmail('row9', deps)).toEqual({ kind: 'sent' })
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({ to: 'buyer@squarage.test', subject: 'Your Squarage order #0102 is ready for pickup', idempotencyKey: 'order-email/row9', refId: 'order-email/row9' })
  expect(messages[0].text).toContain('text us at (310) 555-0100')
  expect(recorded).toEqual([{ status: 'sent', resendId: 're_1', at: new Date('2026-12-17T12:00:00Z') }])
  // with no number set on the server, a reply only
  messages.length = 0
  await sendOrderEmail('row9', { ...deps, textNumber: undefined })
  expect(messages[0].text).toContain('Reply to this email to pick a time.')
})

test('the queue statement: one statement, the row to the order\'s own address, nothing for an order cancelled, with no address or not at the step', () => {
  const { sql, params } = new PgDialect().sqlToQuery(queueOfficeEmail({ emailId: 'e1', orderId: 'o1', kind: 'built', again: false, now: new Date('2026-12-17T12:00:00Z') }))
  expect(sql).toContain("select id, email from o where email <> '' and not cancelled and at_step")
  // at the step, read as the office reads it: a step the delivery does not have is the delivery's own
  expect(sql).toContain("when 'built' then step = 'built' or (delivery = 'local_delivery' and step in ('shipped', 'ready_for_pickup'))")
  expect(sql).toContain("when 'ready_for_pickup' then delivery = 'pickup' and step in ('ready_for_pickup', 'shipped')")
  expect(sql).toContain('insert into order_emails (id, order_id, kind, to_email, status)')
  expect(sql).toContain('on conflict do nothing')
  // made new only when asked, never a row with a shipment, never one being sent this minute (a claim younger than ten minutes)
  expect(sql).toContain('update order_emails e set id = ')
  expect(sql).toContain('e.shipment_id is null and not (e.status = \'queued\' and case when left(e.error, ')
  expect(params).toContain('2026-12-17T11:50:00.000Z')
  expect(params).toContain(false)
  // the address is the order's, read in the statement: none is a parameter
  expect(params.filter((param) => typeof param === 'string' && param.includes('@'))).toEqual([])
})

test('sendAnswer: what a press is told', () => {
  expect(sendAnswer({ kind: 'sent' })).toEqual({ ok: true, data: { message: 'Sent.' } })
  expect(sendAnswer({ kind: 'held' })).toEqual({ ok: true, data: { message: 'Held: this machine does not mail that address. It sends in production.' } })
  expect(sendAnswer({ kind: 'off' })).toEqual({ ok: false, message: 'Email is not set up on this machine.' })
  expect(sendAnswer({ kind: 'taken' })).toEqual({ ok: false, message: 'That email is sent or being sent already.' })
  expect(sendAnswer({ kind: 'not_sent', reason: 'Not sent: the order was cancelled.' })).toEqual({ ok: false, message: 'Not sent: the order was cancelled.' })
  expect(sendAnswer({ kind: 'failed', reason: 'The send failed.' })).toEqual({ ok: false, message: 'It did not send. The send failed.' })
})

test('the Emails tab shows every template: each has a name and renders with the invented order, and every kind an order can send is among them', () => {
  for (const name of TEMPLATES) {
    const mail = sampleEmail(name, [])
    expect(TEMPLATE_NAMES[name]).toMatch(/\S/)
    expect(mail.subject).toMatch(/\S/)
    expect(mail.html).toMatch(/^<!DOCTYPE html/)
  }
  for (const kind of EMAIL_KINDS) expect(TEMPLATES as readonly string[]).toContain(kind)
  expect(sampleEmail('in_production', []).subject).toBe('Your Squarage order #1001 is in production')
  expect(sampleEmail('built', []).subject).toBe('Your Squarage order #1001 is built')
  expect(sampleEmail('receipt', []).subject).toBe('Your Squarage receipt, order #1001')
  expect(sampleEmail('receipt', []).text).toContain('Paid Dec 5, 2026 online.')
})

test('the ready-for-pickup sample shows the number the server has set, as it will be sent; with none it asks for a reply only', () => {
  expect(sampleEmail('ready_for_pickup', [], undefined, false, '(310) 555-0100').text).toContain('Reply to this email or text us at (310) 555-0100 to pick a time.')
  expect(sampleEmail('ready_for_pickup', []).text).toContain('Reply to this email to pick a time.')
  expect(sampleEmail('ready_for_pickup', []).text).not.toContain('text us')
})

test('the log names every kind in words', () => {
  for (const kind of EMAIL_KINDS) expect(KIND_WORDS[kind]).toMatch(/\S/)
})

test('emailLine: what an order\'s page says of one of its emails', () => {
  const now = new Date('2026-12-17T20:00:00Z')
  expect(emailLine('Receipt', null, now)).toBeNull()
  expect(emailLine('Receipt', { status: 'sent', error: null, sentAt: new Date('2026-12-16T20:00:00Z') }, now)).toBe('Receipt sent 12/16')
  expect(emailLine('Receipt', { status: 'sent', error: null, sentAt: null }, now)).toBe('Receipt sent')
  expect(emailLine('Customer email', { status: 'failed', error: 'The send failed.', sentAt: null }, now)).toBe('Customer email failed')
  expect(emailLine('Customer email', { status: 'queued', error: null, sentAt: null }, now)).toBe('Customer email waiting')
  expect(emailLine('Customer email', { status: 'queued', error: 'Held: this machine does not mail that address.', sentAt: null }, now)).toBe('Customer email waiting')
})

