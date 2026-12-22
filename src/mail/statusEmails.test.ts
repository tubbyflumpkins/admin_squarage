import { builtEmail, confirmationEmail, inProductionEmail, orderNo, readyForPickupEmail, receiptEmail, shippedEmail, WORDMARK_URL, type ReceiptData, type StatusEmailData } from './orderEmails.email'

// The three emails a status can send, the receipt, and the number as every email writes it.

const base: StatusEmailData = { number: 102, customerName: 'Sample Customer', orderUrl: 'https://www.squarage.test/order/TOKEN123' }
const lines = [
  { title: 'Warped Shelf <script>alert(1)</script>', variantTitle: 'Oak & Walnut', quantity: 2, unitCents: 125_000, lineCents: 250_000, imageSrc: 'https://cdn.example.test/a.jpg' },
  { title: 'Posé Chair', variantTitle: '', quantity: 1, unitCents: 45_050, lineCents: 45_050, imageSrc: null },
]
const receipt: ReceiptData = {
  ...base,
  lines,
  subtotalCents: 295_050,
  discountCents: 0,
  shippingCents: 4_500,
  shippingLabel: 'Standard',
  taxCents: 20_000,
  totalCents: 319_550,
  delivery: 'shipping',
  paidWords: 'Paid Dec 5, 2026 in cash',
  unpaid: false,
  refundedCents: 0,
}

// No email promises a date or a number of days
const DATE_PROMISE = /\b\d+\s*(-|to)?\s*\d*\s*(business\s+)?(days?|weeks?|months?)\b|\bwithin\b|\bestimated\b|\barrives?\b|\bdelivery date\b|\bby (mon|tues|wednes|thurs|fri|satur|sun)day\b/i
const every = [
  inProductionEmail(base),
  builtEmail({ ...base, delivery: 'shipping' }),
  builtEmail({ ...base, delivery: 'pickup' }),
  readyForPickupEmail({ ...base, textNumber: '(310) 555-0100' }),
  readyForPickupEmail({ ...base, textNumber: null }),
  receiptEmail(receipt),
]

test('orderNo: at least four digits, never cut', () => {
  expect([orderNo(7), orderNo(102), orderNo(1042), orderNo(12345)]).toEqual(['#0007', '#0102', '#1042', '#12345'])
})

test('every email writes the number as #0102: the subject, the page and the text, the confirmation and the shipped notice too', () => {
  const lineless = { number: 102, customerName: 'Sample Customer', lines, orderUrl: base.orderUrl }
  const old = [
    confirmationEmail({ ...lineless, subtotalCents: 0, discountCents: 0, shippingCents: 0, shippingLabel: null, taxCents: 0, totalCents: 0, delivery: 'pickup', shipTo: null }),
    shippedEmail({ ...lineless, carrier: 'UPS', trackingNumber: '1Z', trackingUrl: null }),
  ]
  for (const mail of [...every, ...old]) {
    expect(mail.subject).toContain('#0102')
    expect(mail.html).toContain('Order #0102')
    expect(mail.text).toContain('Order #0102')
    expect(mail.subject + mail.html + mail.text).not.toMatch(/#102\b/)
  }
})

test('in production: the subject, the two sentences, the way to the order, in the page and in the text', () => {
  const mail = inProductionEmail(base)
  expect(mail.subject).toBe('Your Squarage order #0102 is in production')
  for (const part of ['We have started', 'Hi Sample,', 'We have started building your order.', 'We will write again when it is ready.']) {
    expect(mail.html).toContain(part)
    expect(mail.text).toContain(part)
  }
  expect(mail.html).toContain('href="https://www.squarage.test/order/TOKEN123"')
  expect(mail.html).toContain('View your order')
  expect(mail.text).toContain('View your order: https://www.squarage.test/order/TOKEN123')
  expect(mail.text).toContain('Reply to this email and it reaches the studio.')
})

test('built: an order that ships is told the tracking comes next; a pickup or a local delivery is told the studio will write', () => {
  const ships = builtEmail({ ...base, delivery: 'shipping' })
  expect(ships.subject).toBe('Your Squarage order #0102 is built')
  for (const part of ['It is built', 'Your order is built.', 'Next we pack it and send it.', 'You will get the tracking when it ships.']) {
    expect(ships.html).toContain(part)
    expect(ships.text).toContain(part)
  }
  expect(ships.html + ships.text).not.toContain('handover')
  for (const delivery of ['pickup', 'local_delivery'] as const) {
    const mail = builtEmail({ ...base, delivery })
    expect(mail.subject).toBe('Your Squarage order #0102 is built')
    for (const part of ['Your order is built.', 'We will write soon to arrange the handover.']) {
      expect(mail.html).toContain(part)
      expect(mail.text).toContain(part)
    }
    expect(mail.html + mail.text).not.toContain('tracking')
  }
})

test('ready for pickup: with the studio\'s number it asks for a reply or a text; with none, a reply only. No address either way', () => {
  const withNumber = readyForPickupEmail({ ...base, textNumber: '(310) 555-0100' })
  expect(withNumber.subject).toBe('Your Squarage order #0102 is ready for pickup')
  for (const part of ['Ready for pickup', 'Your order is ready.', 'Reply to this email or text us at (310) 555-0100 to pick a time.']) {
    expect(withNumber.html).toContain(part)
    expect(withNumber.text).toContain(part)
  }
  for (const textNumber of [null, '', '   ']) {
    const mail = readyForPickupEmail({ ...base, textNumber })
    for (const part of ['Your order is ready.', 'Reply to this email to pick a time.']) {
      expect(mail.html).toContain(part)
      expect(mail.text).toContain(part)
    }
    expect(mail.html + mail.text).not.toMatch(/text us|\(\d{3}\)/)
  }
  for (const mail of [withNumber, readyForPickupEmail({ ...base, textNumber: null })]) expect(mail.html + mail.text).not.toMatch(/address|\bSt\b|Street|We will send/i)
})

test('a number with markup in it is escaped, and cannot break the line', () => {
  const mail = readyForPickupEmail({ ...base, textNumber: '<b>310</b>\n555' })
  expect(mail.html).toContain('text us at &lt;b&gt;310&lt;/b&gt; 555 to pick a time.')
  expect(mail.html).not.toContain('<b>310')
})

test('the receipt of a paid order: the items, the sums, how it was paid, and the way to the order', () => {
  const mail = receiptEmail(receipt)
  expect(mail.subject).toBe('Your Squarage receipt, order #0102')
  for (const part of ['Your receipt', 'Here is your receipt for order #0102.', 'Posé Chair', 'Quantity 2', '$2,500.00', '$450.50', '$2,950.50', 'Shipping (Standard)', '$45.00', '$200.00', '$3,195.50', 'Paid Dec 5, 2026 in cash.']) {
    expect(mail.html).toContain(part)
    expect(mail.text).toContain(part)
  }
  expect(mail.text).toContain('Total: $3,195.50')
  expect(mail.html + mail.text).not.toContain('Total due')
  expect(mail.html + mail.text).not.toContain('Refunded')
  expect(mail.html).toContain('href="https://www.squarage.test/order/TOKEN123"')
  expect(mail.html).toContain('<img src="https://cdn.example.test/a.jpg" alt=""')
})

test('the receipt of an order not paid yet says what is due, and never that it was paid', () => {
  const mail = receiptEmail({ ...receipt, unpaid: true, paidWords: 'Not paid yet' })
  for (const part of ['Not paid yet. Total due $3,195.50.']) {
    expect(mail.html).toContain(part)
    expect(mail.text).toContain(part)
  }
  expect(mail.text).toContain('Total due: $3,195.50')
  expect(mail.html + mail.text).not.toMatch(/\bPaid\b/)
})

test('the receipt says a part refund on its own line, a full one alone; a discount has its line; free shipping is $0.00', () => {
  const part = receiptEmail({ ...receipt, refundedCents: 5_000 })
  expect(part.text).toContain('Paid Dec 5, 2026 in cash.\nRefunded $50.00.')
  expect(part.html).toContain('Refunded $50.00.')
  const all = receiptEmail({ ...receipt, paidWords: 'Refunded', refundedCents: 319_550 })
  expect(all.text).toContain('\nRefunded.\n')
  expect(all.text).not.toContain('Refunded $')
  const discounted = receiptEmail({ ...receipt, discountCents: 1_000, shippingCents: 0, shippingLabel: null })
  expect(discounted.text).toContain('Discount: -$10.00')
  expect(discounted.text).toContain('Shipping: $0.00')
  expect(receiptEmail(receipt).text).not.toContain('Discount')
  // a pickup's shipping line names no service
  expect(receiptEmail({ ...receipt, delivery: 'pickup' }).text).toContain('Shipping: $45.00')
})

test('titles, names and the paid words are escaped; nothing reaches the subject but one line', () => {
  for (const name of ['<b>x</b>', '"><img src=x>', 'x\r\ny']) {
    for (const mail of [inProductionEmail({ ...base, customerName: name }), builtEmail({ ...base, delivery: 'pickup', customerName: name }), readyForPickupEmail({ ...base, textNumber: null, customerName: name }), receiptEmail({ ...receipt, customerName: name })]) {
      expect(mail.html).not.toContain('<b>x')
      expect(mail.html).not.toContain('<img src=x')
      expect(mail.subject).not.toMatch(/[\r\n<>]/)
    }
  }
  const mail = receiptEmail({ ...receipt, paidWords: 'Paid <i>today</i>' })
  expect(mail.html).not.toContain('<script>alert(1)</script>')
  expect(mail.html).toContain('Warped Shelf &lt;script&gt;alert(1)&lt;/script&gt;')
  expect(mail.html).toContain('Oak &amp; Walnut')
  expect(mail.html).toContain('Paid &lt;i&gt;today&lt;/i&gt;.')
})

test('an order link that is no web address draws no button and no line of text; a hostile wordmark falls back', () => {
  for (const orderUrl of ['javascript:alert(1)', '/order/x', 'http://example.test/order/x', '']) {
    for (const mail of [inProductionEmail({ ...base, orderUrl }), receiptEmail({ ...receipt, orderUrl })]) {
      expect(mail.html).not.toContain('View your order')
      expect(mail.text).not.toContain('View your order')
    }
  }
  expect(inProductionEmail({ ...base, wordmarkUrl: 'javascript:alert(1)' }).html).toContain(`src="${WORDMARK_URL}"`)
  expect(receiptEmail({ ...receipt, wordmarkUrl: '/images/email/wordmark.png' }).html).toContain(`src="${WORDMARK_URL}"`)
  expect(receiptEmail({ ...receipt, preview: true, wordmarkUrl: '/images/email/wordmark.png' }).html).toContain('src="/images/email/wordmark.png"')
})

test('no email promises a date or a number of days, and none uses an em dash', () => {
  for (const mail of every) {
    // the receipt's own paid day is a fact, not a promise: it is taken out before the check
    const words = (mail.subject + ' ' + mail.text).replace('Paid Dec 5, 2026 in cash.', '')
    expect(words).not.toMatch(DATE_PROMISE)
    expect(mail.subject + mail.html + mail.text).not.toContain('—')
  }
})
