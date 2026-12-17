// @vitest-environment node
import { buildOrderEmail, type OrderFacts } from './orderMail'

// A custom link's paid order through the confirmation's template: its lines have no product and no photo, its
// shipping is the link's own (fixed, free) or a pickup, its source is custom_link. It must render whole.

const frozen = (lines: object[]) => JSON.stringify(lines)
const shelf = { variantId: null, productId: null, title: 'Tall Wave', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 120_000, fromStock: false, imageSrc: null }
const sheets = { variantId: null, productId: null, title: 'Baltic Birch Plywood 4x8', variantTitle: '', collection: '', quantity: 5, unitCents: 4_000, fromStock: true, imageSrc: null }
const SITE = 'https://site.test'

const facts = (over: Partial<OrderFacts>): OrderFacts => ({
  number: 77, customerName: 'Link Customer', delivery: 'shipping', step: null, shippingCents: 18_500, taxCents: 0, discountCents: 0, shippingService: 'Shipping', address: '12 Invented Street\nAustin, TX 78701', shipToName: 'Pat Invented',
  statusToken: 'linkStatusTokenAbCdEfGhIjKlMnOp', cancelled: false, paidCents: 138_500, refundedCents: null,
  lines: [{ title: 'Tall Wave, Console / Walnut', quantity: 1, unitCents: 120_000 }], frozen: frozen([shelf]), shipment: null, ...over,
})

function render(over: Partial<OrderFacts>) {
  const built = buildOrderEmail('confirmation', facts(over), SITE)
  if ('problem' in built) throw new Error(built.problem)
  return built.email
}

test.each([
  ['a fixed link', {}],
  ['a free link', { shippingCents: 0, shippingService: 'Free shipping', paidCents: 120_000 }],
  ['an invoice picked up', { delivery: 'pickup' as const, shippingCents: 0, shippingService: null, address: '', shipToName: null, paidCents: 20_000, lines: [{ title: 'Baltic Birch Plywood 4x8', quantity: 5, unitCents: 4_000 }], frozen: frozen([sheets]) }],
])('%s: the confirmation renders, with no empty picture box and no "undefined"', (_, over) => {
  const { subject, html, text } = render(over)
  for (const part of [subject, html, text]) {
    expect(part).not.toContain('undefined')
    expect(part).not.toContain('null')
    expect(part).not.toContain('[object')
  }
  // the wordmark is the only picture: a line with no photo has no <img> and no empty box
  expect(html.match(/<img\b/g) ?? []).toHaveLength(1)
  expect(html).toContain('77')
  expect(html).toContain('/order/linkStatusTokenAbCdEfGhIjKlMnOp')
})

test('a shelf link\'s line carries the design name and its variant title; an invoice\'s its description', () => {
  const shelfMail = render({})
  expect(shelfMail.html).toContain('Tall Wave')
  expect(shelfMail.html).toContain('Console / Walnut')
  expect(shelfMail.text).toContain('Tall Wave')
  const invoiceMail = render({ lines: [{ title: 'Baltic Birch Plywood 4x8', quantity: 5, unitCents: 4_000 }], frozen: frozen([sheets]), shippingCents: 0, paidCents: 20_000 })
  expect(invoiceMail.html).toContain('Baltic Birch Plywood 4x8')
  expect(invoiceMail.html).not.toContain('Default Title')
})

test('a shelf link\'s confirmation names the product, never the person the design is named after', () => {
  const office = 'Stripe proof: Test Customer, Console / Walnut'
  const named = { variantId: null, productId: null, title: 'Warped Console', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 120_000, fromStock: false, imageSrc: null, officeTitle: office }
  const mail = render({ lines: [{ title: office, quantity: 1, unitCents: 120_000 }], frozen: frozen([named]) })
  expect(mail.html).toContain('Warped Console')
  expect(mail.text).toContain('Warped Console')
  for (const part of [mail.subject, mail.html, mail.text]) expect(part).not.toContain('Test Customer')
})

test('delivery wording follows the link\'s shipping: the label for a fixed link, none promised for a pickup', () => {
  expect(render({}).text).toContain('Shipping')
  const pickup = render({ delivery: 'pickup', shippingCents: 0, shippingService: null, address: '', shipToName: null })
  expect(pickup.html).not.toContain('Invented Street')
  expect(pickup.text).not.toContain('Invented Street')
  expect(pickup.text).not.toContain('Austin')
})

test('a free link says Free in both versions', () => {
  const free = render({ shippingCents: 0, shippingService: 'Free shipping', paidCents: 120_000 })
  expect(free.html).toContain('Free')
  expect(free.text).toContain('Free')
})
