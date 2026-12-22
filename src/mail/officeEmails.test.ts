import { PgDialect } from 'drizzle-orm/pg-core'
import { ORDER_EMAIL_KINDS } from '@/db/schema'
import { EMAIL_KINDS, OFFICE_KINDS, buildOrderEmail, emailKindOf, sendOrderEmail, type EmailRow, type MailDeps, type OrderFacts } from './orderMail'
import { orderPageOn } from './orderPage'
import { queueOfficeEmail } from './orderMailStatements'
import { sendAnswer, testSendAnswer } from './outcome'
import type { MailMessage } from './send'
import { sampleEmail, TEMPLATE_NAMES, TEMPLATES } from './samples'
import { KIND_WORDS, RECEIPT_SENT_WORDS, emailLine } from './states'

// The emails the office sends by hand from an order's page: how each is built from the order, and how its row is queued.

const SITE = 'https://www.squarage.test'
const facts = (over: Partial<OrderFacts> = {}): OrderFacts => ({
  number: 102,
  customerName: 'Buyer Test',
  delivery: 'shipping',
  step: null,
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
/** The email of a kind, for an order standing at the step the kind is about (unless `over` says otherwise). */
const built = (kind: EmailRow['kind'], over: Partial<OrderFacts> = {}, textNumber: string | null = null) => {
  const made = buildOrderEmail(kind, facts({ step: kind === 'in_production' || kind === 'built' || kind === 'ready_for_pickup' ? kind : null, ...over }), SITE, textNumber)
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

test('the receipt of an order paid by transfer says it in the words of the customer\'s order page: "by bank transfer"', () => {
  const mail = built('receipt', { paidVia: 'transfer' })
  expect(mail.text).toContain('Paid Dec 5, 2026 by bank transfer.')
  expect(mail.html).toContain('Paid Dec 5, 2026 by bank transfer.')
  expect(mail.text).not.toContain('by transfer')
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
  // Words the office reads on an order's page for the weeks before the website's switch: no variable's name, no "this machine"
  expect(buildOrderEmail(kind, facts(), null)).toEqual({ problem: "Not sent: the website's order page is not switched on yet." })
  // The one test of "switched on" (orderPageOn): the webhook queues no confirmation for an office order by it
  expect(orderPageOn(null)).toBe(false)
  expect(orderPageOn('https://www.site.test')).toBe(true)
})

// THE SENDER'S OWN CHECK OF THE STEP: the queue checks it when a row is made (queueOfficeEmail); a row that
// failed and is sent again a week later comes through here, as every send does
const STEP_KINDS = ['in_production', 'built', 'ready_for_pickup'] as const
const NOT_NOW = { problem: 'Not sent: the order is not at that step now.' }

test('an email about a step is built only while the order is at that step: one that has moved on, or back, is told nothing of it', () => {
  const all = [null, 'in_production', 'built', 'shipped', 'ready_for_pickup', 'delivered', 'picked_up', 'not a step']
  for (const step of all) {
    // shipping: in production at in production, built at built, and nowhere else
    expect('email' in buildOrderEmail('in_production', facts({ step }), SITE), `in_production at ${step}`).toBe(step === 'in_production')
    expect('email' in buildOrderEmail('built', facts({ step }), SITE), `built at ${step}`).toBe(step === 'built')
    // a pickup: ready for pickup at its own step, or at a leftover `shipped` from before the delivery was changed (the office reads that as ready for pickup)
    expect('email' in buildOrderEmail('ready_for_pickup', facts({ delivery: 'pickup', step }), SITE), `ready at ${step}`).toBe(step === 'ready_for_pickup' || step === 'shipped')
    // a local delivery has no step between built and delivered: a leftover one reads built
    expect('email' in buildOrderEmail('built', facts({ delivery: 'local_delivery', step }), SITE), `local built at ${step}`).toBe(step === 'built' || step === 'shipped' || step === 'ready_for_pickup')
  }
  // the sequence: "is in production" failed, the order was delivered, someone presses Send again
  expect(buildOrderEmail('in_production', facts({ step: 'delivered' }), SITE)).toEqual(NOT_NOW)
  expect(buildOrderEmail('built', facts({ step: 'in_production' }), SITE)).toEqual(NOT_NOW)
  expect(buildOrderEmail('ready_for_pickup', facts({ delivery: 'pickup', step: 'picked_up' }), SITE)).toEqual(NOT_NOW)
  // the receipt and the confirmation are about no step
  for (const step of all) for (const kind of ['receipt', 'confirmation'] as const) expect('email' in buildOrderEmail(kind, facts({ step }), SITE)).toBe(true)
})

test('the sender itself refuses: a failed step email sent again after the order moved on mails nothing, and the row says why', async () => {
  const row: EmailRow = { id: 'row7', orderId: 'o1', shipmentId: null, kind: 'in_production', toEmail: 'buyer@squarage.test', mark: 'sending 2026-12-17T12:00:00.000Z' }
  const messages: MailMessage[] = []
  const recorded: unknown[] = []
  const deps = (step: string | null): MailDeps => ({
    store: { claim: async () => row, load: async () => facts({ step }), record: async (_id, _mark, outcome) => void recorded.push(outcome) },
    sendMail: async (message) => {
      messages.push(message)
      return { kind: 'sent', id: 're_1' }
    },
    siteUrl: SITE,
    configured: () => true,
    now: () => new Date('2026-12-17T12:00:00Z'),
  })
  expect(await sendOrderEmail('row7', deps('delivered'))).toEqual({ kind: 'not_sent', reason: 'Not sent: the order is not at that step now.' })
  expect(messages).toEqual([])
  expect(recorded).toEqual([{ status: 'failed', error: 'Not sent: the order is not at that step now.' }])
  // still at the step, the same row goes
  expect(await sendOrderEmail('row7', deps('in_production'))).toEqual({ kind: 'sent' })
  expect(messages).toHaveLength(1)
})

test('an order cancelled, or refunded in full, is mailed none of the four status emails, whatever its step', () => {
  const shipment = { carrier: 'UPS', trackingNumber: '1Z', trackingUrl: null, status: 'label_bought' }
  for (const kind of [...STEP_KINDS, 'shipped'] as const) {
    const at = kind === 'shipped' ? 'shipped' : kind
    const delivery = kind === 'ready_for_pickup' ? ('pickup' as const) : ('shipping' as const)
    expect('email' in buildOrderEmail(kind, facts({ step: at, delivery, shipment }), SITE), kind).toBe(true)
    expect(buildOrderEmail(kind, facts({ step: at, delivery, shipment, cancelled: true }), SITE)).toEqual({ problem: 'Not sent: the order was cancelled.' })
    expect(buildOrderEmail(kind, facts({ step: at, delivery, shipment, paidVia: 'stripe', paidCents: 55_000, refundedCents: 55_000 }), SITE)).toEqual({ problem: 'Not sent: the order was refunded in full.' })
  }
})

test('the money is the customer\'s: a Stripe payment on an order paid another way is not its total, and its refund does not stop the mail', () => {
  // paid in cash, and a stray Stripe payment came too: the receipt's total is the order's, not the stray amount
  const stray = built('receipt', { paidVia: 'cash', paidCents: 12_300 })
  expect(stray.text).toContain('Total: $550.00')
  expect(stray.text).toContain('Paid Dec 5, 2026 in cash.')
  expect(stray.text).not.toContain('$123.00')
  // the stray payment refunded in full: the order is still paid, in cash, and nothing says Refunded
  const refunded = built('receipt', { paidVia: 'cash', paidCents: 12_300, refundedCents: 12_300 })
  expect(refunded.text).toContain('Paid Dec 5, 2026 in cash.')
  expect(refunded.text).not.toContain('Refunded')
  expect('email' in buildOrderEmail('in_production', facts({ step: 'in_production', paidVia: 'cash', paidCents: 12_300, refundedCents: 12_300 }), SITE)).toBe(true)
  // an order marked not paid after Stripe gave everything back is still refunded in full
  expect(buildOrderEmail('receipt', facts({ paidDay: null, paidVia: null, paidCents: 55_000, refundedCents: 55_000 }), SITE)).toEqual({ problem: 'Not sent: the order was refunded in full.' })
})

test('a kind this code does not know is never sent: the row says so', async () => {
  expect(buildOrderEmail(null, facts(), SITE)).toEqual({ problem: 'Not sent: this kind of email is not known here.' })
})

test('the sender hands the studio\'s number to the email, and sends a hand-queued row like any other: its own key, the row\'s address', async () => {
  const row: EmailRow = { id: 'row9', orderId: 'o1', shipmentId: null, kind: 'ready_for_pickup', toEmail: 'buyer@squarage.test', mark: 'sending 2026-12-17T12:00:00.000Z' }
  const messages: MailMessage[] = []
  const recorded: unknown[] = []
  const deps: MailDeps = {
    store: { claim: async () => row, load: async () => facts({ delivery: 'pickup', step: 'ready_for_pickup' }), record: async (_id, _mark, outcome) => void recorded.push(outcome) },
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

test('testSendAnswer: what Send me a test says. A hold starts with "Held" (the go-live checklist stops on that word) and names no variable', () => {
  expect(testSendAnswer({ kind: 'sent', id: 'r1' })).toEqual({ ok: true, data: { message: 'Test sent to you.' } })
  expect(testSendAnswer({ kind: 'off' })).toEqual({ ok: false, message: 'Email is not set up yet.' })
  expect(testSendAnswer({ kind: 'held', reason: 'Held: this machine mails only its allowed address.' })).toEqual({ ok: false, message: 'Held: this machine does not mail your address. It sends in production.' })
  expect(testSendAnswer({ kind: 'failed', reason: 'The send failed.' })).toEqual({ ok: false, message: 'It did not send. The send failed.' })
})

test('sendAnswer: what a press is told', () => {
  expect(sendAnswer({ kind: 'sent' })).toEqual({ ok: true, data: { message: 'Sent.' } })
  expect(sendAnswer({ kind: 'held' })).toEqual({ ok: true, data: { message: 'Held: this machine does not mail that address. It sends in production.' } })
  expect(sendAnswer({ kind: 'off' })).toEqual({ ok: false, message: 'Email is not set up yet.' })
  expect(sendAnswer({ kind: 'taken' })).toEqual({ ok: false, message: 'That email is sent or being sent already.' })
  expect(sendAnswer({ kind: 'not_sent', reason: 'Not sent: the order was cancelled.' })).toEqual({ ok: false, message: 'Not sent: the order was cancelled.' })
  expect(sendAnswer({ kind: 'failed', reason: 'The send failed.' })).toEqual({ ok: false, message: 'It did not send. The send failed.' })
})

test('the welcome sample shows the link a code made now is mailed with: the query for a Shopify code (and when no form is named), the fragment on www for a Stripe code', () => {
  const sample = (...form: ['query' | 'fragment'] | []) => sampleEmail('welcome', [], undefined, false, null, ...form).html
  expect(sample()).toContain('href="https://www.squarage.com/products?discount=WELCOME10-SAMPLE"')
  expect(sample('query')).toBe(sample())
  expect(sample('fragment')).toContain('href="https://www.squarage.com/products#discount=WELCOME10-SAMPLE"')
  expect(sample('fragment')).not.toContain('?discount=')
  // No other template has such a link: the form changes nothing of them
  for (const name of TEMPLATES.filter((one) => one !== 'welcome')) expect(sampleEmail(name, [], undefined, false, null, 'fragment')).toEqual(sampleEmail(name, []))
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
  // the receipt keeps only its last send, and its line says so
  expect(emailLine('Receipt', { status: 'sent', error: null, sentAt: new Date('2026-12-17T20:00:00Z') }, now, RECEIPT_SENT_WORDS)).toBe('Receipt last emailed 12/17')
  expect(emailLine('Receipt', { status: 'sent', error: null, sentAt: null }, now, RECEIPT_SENT_WORDS)).toBe('Receipt last emailed')
  expect(emailLine('Receipt', { status: 'queued', error: null, sentAt: null }, now, RECEIPT_SENT_WORDS)).toBe('Receipt waiting')
  expect(emailLine('Customer email', { status: 'failed', error: 'The send failed.', sentAt: null }, now)).toBe('Customer email failed')
  expect(emailLine('Customer email', { status: 'queued', error: null, sentAt: null }, now)).toBe('Customer email waiting')
  expect(emailLine('Customer email', { status: 'queued', error: 'Held: this machine does not mail that address.', sentAt: null }, now)).toBe('Customer email waiting')
})

