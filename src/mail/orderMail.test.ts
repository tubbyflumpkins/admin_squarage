import { HELD_WORDS } from './guard'
import { afterPayment, buildOrderEmail, sendOrderEmail, SENDING_PREFIX, type EmailRow, type MailDeps, type MailStore, type OrderFacts, type Recorded } from './orderMail'
import type { MailMessage, MailResult } from './send'

const ROW: EmailRow = { id: 'row1', orderId: 'o1', shipmentId: null, kind: 'confirmation', toEmail: 'buyer@squarage.test', mark: 'sending 2026-12-16T12:00:00.000Z' }
const FACTS: OrderFacts = {
  number: 12,
  customerName: 'Buyer Test',
  delivery: 'shipping',
  step: null,
  shippingCents: 4000,
  taxCents: 1000,
  discountCents: 0,
  shippingService: 'Standard',
  address: '1 Test St\nLos Angeles, CA 90012',
  shipToName: 'Buyer Test',
  statusToken: 'TOKENTOKEN',
  cancelled: false,
  paidCents: 55_000,
  refundedCents: null,
  lines: [{ title: 'Shelf', quantity: 1, unitCents: 50_000 }],
  frozen: null,
  shipment: null,
}

/** A store held in memory that claims as the real statement does: only a waiting row, once. */
function fakeStore(facts: OrderFacts | null = FACTS, row: EmailRow = ROW) {
  const state = { claimed: false, done: false, recorded: [] as Recorded[] }
  const store: MailStore = {
    async claim() {
      await Promise.resolve()
      if (state.claimed || state.done) return null
      state.claimed = true
      return row
    },
    async load() {
      return facts
    },
    async record(_id, mark, recorded) {
      if (mark !== row.mark) return
      state.recorded.push(recorded)
      state.claimed = false
      if (recorded.status === 'sent') state.done = true
    },
  }
  return { store, state }
}

function deps(over: Partial<MailDeps> & { result?: MailResult } = {}) {
  const sent: MailMessage[] = []
  const { store, state } = over.store ? { store: over.store, state: null } : fakeStore()
  const made: MailDeps = {
    store,
    sendMail: async (message) => {
      sent.push(message)
      await Promise.resolve()
      return over.result ?? { kind: 'sent', id: 'resend-1' }
    },
    siteUrl: 'https://www.squarage.test',
    configured: () => true,
    now: () => new Date('2026-12-16T12:00:00Z'),
    ...over,
  }
  delete (made as { result?: unknown }).result
  return { made, sent, state }
}

test('sent: the template from the order, the row id as the idempotency key, and the provider id and time recorded', async () => {
  const { made, sent, state } = deps()
  expect(await sendOrderEmail('row1', made)).toEqual({ kind: 'sent' })
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ to: ROW.toEmail, subject: 'Your Squarage order #0012', idempotencyKey: 'order-email/row1', refId: 'order-email/row1' })
  expect(sent[0].html).toContain('https://www.squarage.test/order/TOKENTOKEN')
  expect(sent[0].html).toContain('$550.00')
  expect(state?.recorded).toEqual([{ status: 'sent', resendId: 'resend-1', at: new Date('2026-12-16T12:00:00Z') }])
})

test("an order paid through a pay link (lines typed in the office, nothing frozen): the confirmation goes to the row's address, the payer's, with the receipt link; the order's own email is not read at all", async () => {
  const payer = { ...ROW, toEmail: 'payer@squarage.test' }
  const office: OrderFacts = { ...FACTS, frozen: null, paidDay: '2026-12-16', paidVia: 'stripe', lines: [{ title: 'Chuck, typed in the office', quantity: 2, unitCents: 25_000 }] }
  const { store } = fakeStore(office, payer)
  const { made, sent } = deps({ store })
  expect(await sendOrderEmail('row1', made)).toEqual({ kind: 'sent' })
  expect(sent.map((message) => message.to)).toEqual(['payer@squarage.test'])
  expect(sent[0].html).toContain('https://www.squarage.test/order/TOKENTOKEN')
  expect(sent[0].html).toContain('Chuck, typed in the office')
  // What the send is built from holds no email of the order's
  expect(Object.keys(office).some((key) => /email/i.test(key))).toBe(false)
})

test("every order email that is sent loads its wordmark from the website, never from this app's host", () => {
  const SITE = 'https://www.squarage.test'
  const shipment = { carrier: 'UPS', trackingNumber: '1Z999', trackingUrl: 'https://track.invalid/1Z999', status: 'label_made' }
  const cases: [EmailRow['kind'], OrderFacts][] = [
    ['confirmation', FACTS],
    ['receipt', FACTS],
    ['shipped', { ...FACTS, shipment }],
    ['in_production', { ...FACTS, step: 'in_production' }],
    ['built', { ...FACTS, step: 'built' }],
    ['ready_for_pickup', { ...FACTS, delivery: 'pickup', step: 'ready_for_pickup' }],
  ]
  for (const [kind, facts] of cases) {
    const built = buildOrderEmail(kind, facts, SITE)
    if (!('email' in built)) throw new Error(`${String(kind)}: ${built.problem}`)
    expect(built.email.html, String(kind)).toContain(`src="${SITE}/images/email/wordmark.png"`)
    expect(built.email.html, String(kind)).not.toContain('admin.squarage.com')
    expect(built.email.text, String(kind)).not.toContain('admin.squarage.com')
  }
})

test("a line's photo on this app's photo route is shown from the website's own path in every email with lines; unset, as before", async () => {
  const SITE = 'https://www.squarage.test'
  const OURS = 'https://office.squarage.test'
  const ID = '0b8f6a1e-3c2d-4e5f-8a9b-1c2d3e4f5a6b'
  // (the frozen line is the order's own line still: its title, and no variant to add to it)
  const line = { title: 'Shelf', variantTitle: 'Default Title', imageSrc: `${OURS}/api/store/photo/${ID}` }
  const facts: OrderFacts = { ...FACTS, frozen: JSON.stringify([line]) }
  const shipment = { carrier: 'UPS', trackingNumber: '1Z999', trackingUrl: 'https://track.invalid/1Z999', status: 'label_made' }
  for (const [kind, with_] of [['confirmation', facts], ['receipt', facts], ['shipped', { ...facts, shipment }]] as [EmailRow['kind'], OrderFacts][]) {
    const built = buildOrderEmail(kind, with_, SITE, null, OURS)
    if (!('email' in built)) throw new Error(`${String(kind)}: ${built.problem}`)
    expect(built.email.html, String(kind)).toContain(`src="${SITE}/media/${ID}"`)
    expect(built.email.html, String(kind)).not.toContain('office.squarage.test')
    expect(built.email.text, String(kind)).not.toContain('office.squarage.test')
  }
  // No photo origin handed in (as every older caller): the address is the frozen one
  const before = buildOrderEmail('confirmation', facts, SITE)
  if (!('email' in before)) throw new Error(before.problem)
  expect(before.email.html).toContain(`src="${OURS}/api/store/photo/${ID}"`)
  // A photo on the photo store's own origin is left where it is
  const stored = buildOrderEmail('confirmation', { ...FACTS, frozen: JSON.stringify([{ ...line, imageSrc: 'https://photos.store.test/catalog/a/b.jpg' }]) }, SITE, null, OURS)
  if (!('email' in stored)) throw new Error(stored.problem)
  expect(stored.email.html).toContain('src="https://photos.store.test/catalog/a/b.jpg"')

  // And the sender hands its own photo origin in
  const { store } = fakeStore(facts)
  const { made, sent } = deps({ store, photoOrigin: OURS })
  expect(await sendOrderEmail('row1', made)).toEqual({ kind: 'sent' })
  expect(sent[0].html).toContain(`src="${SITE}/media/${ID}"`)
  expect(sent[0].html).not.toContain('office.squarage.test')
})

test('two senders at once: one send', async () => {
  const { made, sent } = deps()
  const outcomes = await Promise.all([sendOrderEmail('row1', made), sendOrderEmail('row1', made)])
  expect(sent).toHaveLength(1)
  expect(outcomes.map((o) => o.kind).sort()).toEqual(['sent', 'taken'])
  expect((await sendOrderEmail('row1', made)).kind).toBe('taken')
  expect(sent).toHaveLength(1)
})

test('a failure is recorded short, with no address, and never thrown', async () => {
  const { made, state } = deps({ result: { kind: 'failed', reason: 'Resend refused it (validation_error)' } })
  expect(await sendOrderEmail('row1', made)).toEqual({ kind: 'failed', reason: 'Resend refused it (validation_error)' })
  expect(state?.recorded).toEqual([{ status: 'failed', error: 'Resend refused it (validation_error)' }])
  const crash = deps({ sendMail: async () => Promise.reject(new Error(`boom ${ROW.toEmail}`)) })
  expect(await sendOrderEmail('row1', crash.made)).toEqual({ kind: 'failed', reason: 'The send failed.' })
  expect(JSON.stringify(crash.state?.recorded)).not.toContain('buyer@')
})

test('held on this machine: the row stays queued and says why, without the address', async () => {
  const { made, state } = deps({ result: { kind: 'held', reason: HELD_WORDS.not_allowed } })
  expect((await sendOrderEmail('row1', made)).kind).toBe('held')
  expect(state?.recorded).toEqual([{ status: 'queued', error: HELD_WORDS.not_allowed }])
  expect(HELD_WORDS.not_allowed.startsWith('Held:')).toBe(true)
  expect(HELD_WORDS.unset.startsWith('Held:')).toBe(true)
})

test('no mail key: nothing is claimed and nothing is sent', async () => {
  const { made, sent, state } = deps({ configured: () => false })
  expect(await sendOrderEmail('row1', made)).toEqual({ kind: 'off' })
  expect(sent).toHaveLength(0)
  expect(state?.claimed).toBe(false)
})

test('an order refunded in full, cancelled, or gone before sending is not sent, and the row says why', async () => {
  for (const [facts, why] of [
    [{ ...FACTS, refundedCents: 55_000 }, 'refunded in full'],
    [{ ...FACTS, cancelled: true }, 'cancelled'],
    [null, 'gone'],
  ] as const) {
    const { store, state } = fakeStore(facts)
    const { made, sent } = deps({ store })
    const outcome = await sendOrderEmail('row1', made)
    expect(outcome.kind).toBe('not_sent')
    expect(sent).toHaveLength(0)
    expect(state.recorded).toEqual([{ status: 'failed', error: expect.stringContaining(why) }])
  }
  // part of it refunded: still sent
  const part = deps({ store: fakeStore({ ...FACTS, refundedCents: 1000 }).store })
  expect((await sendOrderEmail('row1', part.made)).kind).toBe('sent')
})

test('an order made already refunded in full (its refund was recorded before it): the confirmation queued with it is never sent, after the payment or at any later try', async () => {
  // As the paid batch leaves it: refunded_cents on the order from its first row, all that was paid
  const { store, state } = fakeStore({ ...FACTS, refundedCents: FACTS.paidCents })
  const { made, sent } = deps({ store })
  const logged: string[] = []
  await afterPayment(FACTS.number, async () => ['row1'], (id) => sendOrderEmail(id, made), (line) => void logged.push(line))()
  expect(sent).toHaveLength(0)
  expect(state.recorded).toEqual([{ status: 'failed', error: 'Not sent: the order was refunded in full.' }])
  expect(logged).toEqual([])
  // Refunded for more than was paid (never lowered, whatever Stripe says): the same
  expect(buildOrderEmail('confirmation', { ...FACTS, refundedCents: FACTS.paidCents! + 1 }, 'https://www.squarage.test')).toEqual({ problem: 'Not sent: the order was refunded in full.' })
})

test('no site address or no order page: the row fails with the reason', async () => {
  const noSite = deps({ siteUrl: null })
  expect((await sendOrderEmail('row1', noSite.made)).kind).toBe('not_sent')
  expect(buildOrderEmail('confirmation', { ...FACTS, statusToken: null }, 'https://x.test')).toEqual({ problem: expect.stringContaining('no page') })
})

test('a shipped row builds the shipped email from its shipment', () => {
  const built = buildOrderEmail('shipped', { ...FACTS, shipment: { carrier: 'UPS', trackingNumber: '1Z', trackingUrl: 'https://t.test/1Z', status: 'shipped' } }, 'https://www.squarage.test')
  expect('email' in built && built.email.subject).toBe('Your Squarage order #0012 has shipped')
  expect(buildOrderEmail('shipped', FACTS, 'https://www.squarage.test')).toEqual({ problem: expect.stringContaining('shipment') })
})

test('a shipped row for a voided shipment, or one not confirmed, is never built: the customer is never shown that tracking link', () => {
  const shipment = (status: string) => ({ ...FACTS, shipment: { carrier: 'UPS', trackingNumber: '1ZVOIDED', trackingUrl: 'https://t.test/1ZVOIDED', status } })
  expect(buildOrderEmail('shipped', shipment('voided'), 'https://www.squarage.test')).toEqual({ problem: 'Not sent: the label was voided.' })
  expect(buildOrderEmail('shipped', shipment('buying'), 'https://www.squarage.test')).toEqual({ problem: 'Not sent: the label is not confirmed yet.' })
  // and a live one carries THIS shipment's own carrier, number and address
  const built = buildOrderEmail('shipped', shipment('delivered'), 'https://www.squarage.test')
  expect('email' in built && built.email.html).toContain('1ZVOIDED')
})

test('the claim mark is the one the statements read', () => {
  expect(SENDING_PREFIX).toBe('sending ')
})

describe('after the payment', () => {
  test('sends each waiting row, and a failure is a line in the log, never a throw', async () => {
    const send = vi.fn(async () => ({ kind: 'sent' }) as const)
    await afterPayment(12, async () => ['a', 'b'], send)()
    expect(send.mock.calls.map((call) => (call as unknown[])[0])).toEqual(['a', 'b'])
    const log = vi.fn()
    await expect(afterPayment(12, async () => Promise.reject(new Error('x@y.test')), send, log)()).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith(expect.stringContaining('#12'))
    expect(JSON.stringify(log.mock.calls)).not.toContain('x@y')
  })
})

test('the outcome is written only under the claim that sent it: a sender that overran the limit cannot overwrite a newer claim', async () => {
  const written: { mark: string; recorded: Recorded }[] = []
  const store: MailStore = {
    claim: async () => ROW,
    load: async () => FACTS,
    record: async (_id, mark, recorded) => void written.push({ mark, recorded }),
  }
  await sendOrderEmail('row1', deps({ store }).made)
  expect(written).toEqual([{ mark: ROW.mark, recorded: expect.objectContaining({ status: 'sent' }) }])
})

// A website order paid with a discount code
describe('a discounted order', () => {
  // $500.00 of lines, 10% off: $50.00; shipping $40.00, tax $10.00: Stripe took $500.00
  const DISCOUNTED: OrderFacts = { ...FACTS, discountCents: 5_000, paidCents: 50_000 }
  const built = (kind: EmailRow['kind'], facts: OrderFacts) => {
    const made = buildOrderEmail(kind, facts, 'https://www.squarage.test')
    if (!('email' in made)) throw new Error(`not built: ${made.problem}`)
    return made.email
  }

  test('the confirmation says the subtotal, the discount as a row of its own, and the total Stripe took', () => {
    const { text, html } = built('confirmation', DISCOUNTED)
    expect(text).toContain('Subtotal: $500.00')
    expect(text).toContain('Discount: -$50.00')
    expect(text).toContain('Total: $500.00')
    expect(html).toContain('Discount')
    expect(html).toContain('-$50.00')
  })

  test('an order with no discount has no such row', () => {
    const { text, html } = built('confirmation', FACTS)
    expect(text).not.toContain('Discount')
    expect(html).not.toContain('Discount')
    expect(text).toContain('Total: $550.00')
  })

  test('the receipt email of a discounted order: the same rows', () => {
    const { text } = built('receipt', { ...DISCOUNTED, paidDay: '2026-12-10', paidVia: 'stripe' })
    expect(text).toContain('Discount: -$50.00')
    expect(text).toContain('Total: $500.00')
    expect(text).not.toContain('Total due')
  })

  test('with no Stripe amount on the order the total is the sum less the discount: the same number', () => {
    expect(built('confirmation', { ...DISCOUNTED, paidCents: null }).text).toContain('Total: $500.00')
  })
})
