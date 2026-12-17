import { confirmationEmail, shippedEmail, WORDMARK_URL, type ConfirmationData, type ShippedData } from './orderEmails.email'

const lines = [
  { title: 'Warped Shelf <script>alert(1)</script>', variantTitle: 'Oak & Walnut', quantity: 2, unitCents: 125_000, lineCents: 250_000, imageSrc: 'https://cdn.example.test/a.jpg' },
  { title: 'Posé Chair', variantTitle: '', quantity: 1, unitCents: 45_050, lineCents: 45_050, imageSrc: null },
]
const confirmation: ConfirmationData = {
  number: 1042,
  customerName: 'Sample "Quote" Customer',
  lines,
  subtotalCents: 295_050,
  discountCents: 0,
  shippingCents: 4_500,
  shippingLabel: 'Standard',
  taxCents: 20_000,
  totalCents: 319_550,
  delivery: 'shipping',
  shipTo: { name: 'Sample Customer', address: '1 Test St & Sons\nLos Angeles, CA 90012' },
  orderUrl: 'https://www.squarage.test/order/TOKEN123',
}
const shipped: ShippedData = {
  number: 1042,
  customerName: 'Sample Customer',
  carrier: 'UPS <b>',
  trackingNumber: '1Z999 & 0',
  trackingUrl: 'https://track.example.test/1Z999?a=1&b=2',
  lines,
  orderUrl: 'https://www.squarage.test/order/TOKEN123',
}

const DATE_PROMISE = /\b\d+\s*(-|to)?\s*\d*\s*(business\s+)?(days?|weeks?|months?)\b|\bwithin\b|\bestimated\b|\barrives?\b|\bdelivery date\b/i

describe('the confirmation', () => {
  const mail = confirmationEmail(confirmation)

  test('says thank you and the order number, every line, the sums and the total Stripe took', () => {
    expect(mail.subject).toBe('Your Squarage order #1042')
    for (const part of ['Thank you', 'Order #1042', 'Posé Chair', 'Quantity 2', 'Quantity 1', '$2,500.00', '$450.50', '$2,950.50', 'Shipping (Standard)', '$45.00', '$200.00', '$3,195.50']) {
      expect(mail.html, part).toContain(part)
      expect(mail.text, part.replace('Shipping (Standard)', 'Shipping (Standard)')).toContain(part)
    }
    expect(mail.html).toContain('Total')
    expect(mail.text).toContain('Total: $3,195.50')
  })

  test('the head is the wordmark picture named Squarage, with Studio as live text', () => {
    expect(mail.html).toContain(`<img src="${WORDMARK_URL}" alt="Squarage"`)
    expect(mail.html).toMatch(/>Studio<\/div>/)
  })

  test('one button, View your order, to the order page, in the orange', () => {
    expect(mail.html.match(/<a /g)).toHaveLength(1)
    expect(mail.html).toContain('href="https://www.squarage.test/order/TOKEN123"')
    expect(mail.html).toContain('View your order')
    expect(mail.html).toContain('#ff962d')
    expect(mail.text).toContain('View your order: https://www.squarage.test/order/TOKEN123')
  })

  test('everything put in is escaped: a script title, an ampersand in the address, a quote in the name', () => {
    expect(mail.html).not.toContain('<script>')
    expect(mail.html).toContain('Warped Shelf &lt;script&gt;alert(1)&lt;/script&gt;')
    expect(mail.html).toContain('Oak &amp; Walnut')
    expect(mail.html).toContain('1 Test St &amp; Sons<br/>Los Angeles, CA 90012')
    expect(mail.html).toContain('Hi Sample,')
    // the plain text is not HTML: nothing in it is escaped
    expect(mail.text).toContain('1 Test St & Sons')
    expect(mail.text).toContain('Warped Shelf <script>alert(1)</script>')
  })

  test('shows the delivery: the name and the full address for a shipment and for a local delivery', () => {
    expect(mail.html).toContain('Shipping to')
    expect(mail.html).toContain('Sample Customer<br/>1 Test St')
    const local = confirmationEmail({ ...confirmation, delivery: 'local_delivery' })
    expect(local.html).toContain('Local delivery to')
    expect(local.text).toContain('Local delivery to\nSample Customer\n1 Test St & Sons\nLos Angeles, CA 90012')
  })

  test('a pickup says the studio will write when it is ready, and shows no address', () => {
    const pickup = confirmationEmail({ ...confirmation, delivery: 'pickup', shipTo: null, shippingCents: 0, shippingLabel: null })
    expect(pickup.html).toContain('The studio will write to you when it is ready.')
    expect(pickup.text).toContain('The studio will write to you when it is ready.')
    expect(pickup.html).not.toContain('Shipping to')
    expect(pickup.html).not.toContain('Test St')
  })

  test('no promise of a date or a number of days, no em dash', () => {
    for (const email of [mail, confirmationEmail({ ...confirmation, delivery: 'pickup', shipTo: null }), shippedEmail(shipped)]) {
      expect(email.html).not.toMatch(DATE_PROMISE)
      expect(email.text).not.toMatch(DATE_PROMISE)
      expect(email.html + email.text + email.subject).not.toContain('—')
    }
  })

  test('the note is a paragraph under the greeting when set, and nothing when unset', () => {
    expect(mail.html).not.toContain('NOTE')
    const noted = confirmationEmail({ ...confirmation, note: 'Made to order.\n\nSecond <b>paragraph</b>.' })
    expect(noted.html.indexOf('Hi Sample,')).toBeLessThan(noted.html.indexOf('Made to order.'))
    expect(noted.html.indexOf('Made to order.')).toBeLessThan(noted.html.indexOf('Posé Chair'))
    expect(noted.html).toContain('Second &lt;b&gt;paragraph&lt;/b&gt;.')
    expect(noted.text).toContain('Made to order.\n\nSecond <b>paragraph</b>.')
    expect(confirmationEmail({ ...confirmation, note: '   ' }).html).toBe(confirmationEmail({ ...confirmation, note: null }).html)
  })

  test('a subject never holds a line break, and an address that is not a web address is never linked', () => {
    expect(confirmationEmail({ ...confirmation, number: 7 }).subject).not.toMatch(/[\r\n]/)
    const bad = confirmationEmail({ ...confirmation, orderUrl: 'javascript:alert(1)', lines: [{ ...lines[0], imageSrc: 'javascript:x' }] })
    expect(bad.html).not.toContain('javascript:')
    expect(bad.html).not.toContain('View your order')
  })

  test('the photo column is there only when some line has a photo', () => {
    expect(mail.html).toContain('<img src="https://cdn.example.test/a.jpg" alt=""')
    const bare = confirmationEmail({ ...confirmation, lines: lines.map((line) => ({ ...line, imageSrc: null })) })
    expect(bare.html).not.toContain('width="64"')
    expect(bare.html).toContain('Posé Chair')
  })

  test('a discount shows as a row of its own when there is one', () => {
    expect(mail.html).not.toContain('Discount')
    expect(confirmationEmail({ ...confirmation, discountCents: 5_000 }).text).toContain('Discount: -$50.00')
  })

  test('is one column of at most 600 px in tables, with no web fonts', () => {
    expect(mail.html).toContain('max-width:600px')
    expect(mail.html).not.toMatch(/@font-face|fonts\.googleapis/)
    expect(mail.html).toContain('<table')
  })
})

describe('the shipped notice', () => {
  const mail = shippedEmail(shipped)

  test('has the order number, the carrier and tracking number, the lines and the same order link', () => {
    expect(mail.subject).toBe('Your Squarage order #1042 has shipped')
    for (const part of ['Order #1042', 'Carrier: UPS &lt;b&gt;', 'Tracking number: 1Z999 &amp; 0', 'Posé Chair', 'Warped Shelf']) expect(mail.html, part).toContain(part)
    expect(mail.text).toContain('Carrier: UPS <b>')
    expect(mail.text).toContain('Tracking number: 1Z999 & 0')
    expect(mail.html).toContain('href="https://www.squarage.test/order/TOKEN123"')
    expect(mail.text).toContain('View your order: https://www.squarage.test/order/TOKEN123')
  })

  test('one button Track your package to the tracking address, escaped in the link', () => {
    expect(mail.html).toContain('Track your package')
    expect(mail.html).toContain('href="https://track.example.test/1Z999?a=1&amp;b=2"')
    expect(mail.text).toContain('Track your package: https://track.example.test/1Z999?a=1&b=2')
  })

  test('no tracking address: no Track button, the rest stands', () => {
    const none = shippedEmail({ ...shipped, trackingUrl: null, carrier: null, trackingNumber: null })
    expect(none.html).not.toContain('Track your package')
    expect(none.html).toContain('View your order')
    expect(none.html).toContain(`alt="Squarage"`)
  })
})
