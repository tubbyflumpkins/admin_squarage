import { MAX_ORDER_CENTS } from '@/orders/money'
import {
  LINKS_SHOWN, centsOf, groupLinks, labsOrdersAddress, linkStateOf, optionTitle, orderFromLink, type LinkListRow, type LinkPaidRow,
} from './links'

// Every name here is invented. A real link's customer name never goes in a test.
const NAME = 'E2E links: Test Customer'
const TOKEN = 'e2eLinksTokenAAAAAAAAA'

const listRow = (over: Partial<LinkListRow> = {}): LinkListRow => ({
  token: TOKEN,
  optionNumber: 1,
  status: 'open',
  customerName: NAME,
  priceCents: 55_000,
  variant: 'console',
  finish: 'Walnut',
  createdAt: new Date('2026-12-01T18:00:00Z'),
  orderId: null,
  orderNumber: null,
  ...over,
})

const paidRow = (over: Partial<LinkPaidRow> = {}): LinkPaidRow => ({
  token: TOKEN,
  optionNumber: 1,
  status: 'paid',
  customerName: NAME,
  customerEmail: 'test@example.com',
  priceCents: 55_000,
  currency: 'USD',
  shippingCents: 4_000,
  variant: 'standard',
  finish: 'Walnut',
  render: {},
  shopifyOrderName: '#1042',
  // 01:30 on Dec 2 in UTC is still Dec 1 in the studio (Los Angeles)
  paidAt: new Date('2026-12-02T01:30:00Z'),
  ...over,
})

const invoice = (over: Record<string, unknown> = {}) => ({
  version: 1,
  collection: 'materials',
  variant: 'materials',
  title: 'Baltic Birch Plywood',
  items: [
    { description: 'Baltic birch, 3/4 in, 5 x 5 ft', quantity: 4, unitCents: 12_000 },
    { description: 'Cutting', quantity: 1, unitCents: 2_500 },
  ],
  sheet: null,
  delivery: 'none',
  ...over,
})
const invoiceRow = (over: Partial<LinkPaidRow> = {}) =>
  paidRow({ variant: 'materials', finish: 'Birch', priceCents: 50_500, shippingCents: null, render: invoice(), shopifyOrderName: null, ...over })

describe('centsOf: every shape a price can come in, converted once', () => {
  test('a whole number of cents, zero included, is itself', () => {
    expect(centsOf(55_000)).toBe(55_000)
    expect(centsOf(0)).toBe(0)
  })
  test('cents as text (a numeric column, or a bigint, comes back from the driver as text) is read', () => {
    expect(centsOf('55000')).toBe(55_000)
    expect(centsOf('0')).toBe(0)
  })
  test('a bigint is read', () => {
    expect(centsOf(BigInt(55_000))).toBe(55_000)
  })
  test('anything that is not a whole number of cents from zero is refused, never rounded', () => {
    for (const value of [550.5, -1, '-1', '550.00', '$550', '5,500', '', ' 55000', '1e5', Number.NaN, Infinity, null, undefined, {}, [], true, BigInt(-1)]) {
      expect(centsOf(value), String(value)).toBeNull()
    }
  })
  test('past what JavaScript counts exactly is refused', () => {
    expect(centsOf(Number.MAX_SAFE_INTEGER + 1)).toBeNull()
    expect(centsOf('99999999999999999999')).toBeNull()
  })
})

describe('linkStateOf', () => {
  test('paid when any option is, else open when any is, else revoked', () => {
    expect(linkStateOf(['paid'])).toBe('paid')
    expect(linkStateOf(['revoked', 'paid'])).toBe('paid')
    expect(linkStateOf(['open', 'revoked', 'open'])).toBe('open')
    expect(linkStateOf(['revoked'])).toBe('revoked')
    expect(linkStateOf(['revoked', 'something new'])).toBe('revoked')
  })
})

describe('groupLinks', () => {
  test('rows of one token are one link, its options by number', () => {
    const links = groupLinks([
      listRow({ optionNumber: 3, priceCents: 69_216, finish: 'Oak' }),
      listRow({ optionNumber: 1 }),
      listRow({ optionNumber: 2, status: 'revoked', priceCents: 60_000 }),
    ])
    expect(links).toHaveLength(1)
    expect(links[0]).toEqual({
      token: TOKEN,
      customerName: NAME,
      state: 'open',
      createdDay: '2026-12-01',
      order: null,
      options: [
        { number: 1, variant: 'console', finish: 'Walnut', priceCents: 55_000, state: 'open' },
        { number: 2, variant: 'console', finish: 'Walnut', priceCents: 60_000, state: 'revoked' },
        { number: 3, variant: 'console', finish: 'Oak', priceCents: 69_216, state: 'open' },
      ],
    })
  })

  test('a link with a paid row and a revoked row reads paid', () => {
    const [link] = groupLinks([listRow({ status: 'paid' }), listRow({ optionNumber: 2, status: 'revoked' })])
    expect(link.state).toBe('paid')
  })

  test('newest link first, by its newest row', () => {
    const links = groupLinks([
      listRow({ token: 'olderTokenAAAAAAAAAAAA', createdAt: new Date('2026-09-21T18:00:00Z') }),
      listRow({ token: 'newerTokenAAAAAAAAAAAA', createdAt: new Date('2026-10-08T18:00:00Z') }),
      listRow({ token: 'olderTokenAAAAAAAAAAAA', optionNumber: 2, createdAt: new Date('2026-09-22T18:00:00Z') }),
    ])
    expect(links.map((link) => [link.token, link.createdDay])).toEqual([
      ['newerTokenAAAAAAAAAAAA', '2026-10-08'],
      ['olderTokenAAAAAAAAAAAA', '2026-09-21'],
    ])
  })

  test('the order that carries the token is on the link', () => {
    const [link] = groupLinks([listRow({ status: 'paid', orderId: 'o1', orderNumber: 41 })])
    expect(link.order).toEqual({ id: 'o1', number: 41 })
  })

  test('the name is the one on the link\'s live options, not a revoked one\'s', () => {
    const [link] = groupLinks([listRow({ status: 'revoked', customerName: 'E2E links: Old Name' }), listRow({ optionNumber: 2, customerName: NAME })])
    expect(link.customerName).toBe(NAME)
  })

  test('a price that cannot be read is shown as unknown, not guessed', () => {
    const [link] = groupLinks([listRow({ priceCents: 'twelve' })])
    expect(link.options[0].priceCents).toBeNull()
  })

  test('none is none', () => {
    expect(groupLinks([])).toEqual([])
  })

  test('the card shows the newest five', () => {
    expect(LINKS_SHOWN).toBe(5)
  })
})

describe('optionTitle', () => {
  test('a shelf, a corner and a console with their finish; an invoice', () => {
    expect(optionTitle('standard', 'Walnut')).toBe('Custom shelf, Walnut')
    expect(optionTitle('corner', 'Oak')).toBe('Custom corner shelf, Oak')
    expect(optionTitle('console', 'Birch')).toBe('Custom console, Birch')
    expect(optionTitle('materials', 'Birch')).toBe('Invoice')
    expect(optionTitle('console', '')).toBe('Custom console')
    expect(optionTitle('mystery', 'Oak')).toBe('Custom design, Oak')
  })
})

describe('orderFromLink', () => {
  test('a shelf: one line at the link\'s price, built, paid on labs\' paid day by Shopify, shipping as on the row', () => {
    expect(orderFromLink([paidRow()])).toEqual({
      shareToken: TOKEN,
      customerName: NAME,
      customerEmail: 'test@example.com',
      shippingCents: 4_000,
      paidDay: '2026-12-01',
      paidVia: 'shopify',
      lines: [{ title: 'Custom shelf, Walnut', collection: 'Warped', quantity: 1, unitCents: 55_000, fromStock: false }],
    })
  })

  test('a corner shelf', () => {
    const order = orderFromLink([paidRow({ variant: 'corner', finish: 'Oak', priceCents: 69_216 })])
    expect('lines' in order && order.lines).toEqual([{ title: 'Custom corner shelf, Oak', collection: 'Warped', quantity: 1, unitCents: 69_216, fromStock: false }])
  })

  test('a console, marked paid by hand in labs: paid via other', () => {
    const order = orderFromLink([paidRow({ variant: 'console', finish: 'Birch', shopifyOrderName: null })])
    expect(order).toMatchObject({ paidVia: 'other', lines: [{ title: 'Custom console, Birch', quantity: 1, unitCents: 55_000, fromStock: false }] })
  })

  test('an invoice: its own lines, from stock (materials are bought, not built)', () => {
    expect(orderFromLink([invoiceRow()])).toEqual({
      shareToken: TOKEN,
      customerName: NAME,
      customerEmail: 'test@example.com',
      shippingCents: 0,
      paidDay: '2026-12-01',
      paidVia: 'other',
      lines: [
        { title: 'Baltic birch, 3/4 in, 5 x 5 ft', collection: '', quantity: 4, unitCents: 12_000, fromStock: true },
        { title: 'Cutting', collection: '', quantity: 1, unitCents: 2_500, fromStock: true },
      ],
    })
  })

  test('a row with null shipping (labs left it to Shopify) ships for 0, as the Decisions say', () => {
    expect(orderFromLink([paidRow({ shippingCents: null })])).toMatchObject({ shippingCents: 0 })
    expect(orderFromLink([invoiceRow({ shippingCents: null })])).toMatchObject({ shippingCents: 0 })
  })

  test('shipping as text is read once; shipping that is not whole cents is a problem', () => {
    expect(orderFromLink([paidRow({ shippingCents: '4000' })])).toMatchObject({ shippingCents: 4_000 })
    expect(orderFromLink([paidRow({ shippingCents: 40.5 })])).toEqual({ problem: 'This link\'s shipping cannot be read.' })
    expect(orderFromLink([paidRow({ shippingCents: -1 })])).toEqual({ problem: 'This link\'s shipping cannot be read.' })
  })

  test('a price in any shape but whole cents from zero is a problem', () => {
    for (const priceCents of [550.5, -1, '550.00', null, 'abc']) {
      expect(orderFromLink([paidRow({ priceCents })])).toEqual({ problem: 'This link\'s price cannot be read.' })
    }
    expect(orderFromLink([paidRow({ priceCents: '55000' })])).toMatchObject({ lines: [{ unitCents: 55_000 }] })
  })

  test('made from the paid row only: an open or revoked option beside it is left out', () => {
    const order = orderFromLink([
      paidRow({ optionNumber: 1, status: 'revoked', finish: 'Oak', priceCents: 1 }),
      paidRow({ optionNumber: 2 }),
      paidRow({ optionNumber: 3, status: 'open', finish: 'Birch', priceCents: 2 }),
    ])
    expect(order).toMatchObject({ lines: [{ title: 'Custom shelf, Walnut', unitCents: 55_000 }] })
  })

  test('two paid options: a line each, their shipping added, paid on the later day, by Shopify only if both were', () => {
    const order = orderFromLink([
      paidRow({ optionNumber: 2, finish: 'Oak', shippingCents: 1_000, paidAt: new Date('2026-12-05T20:00:00Z'), shopifyOrderName: null }),
      paidRow({ optionNumber: 1 }),
    ])
    expect(order).toMatchObject({
      shippingCents: 5_000,
      paidDay: '2026-12-05',
      paidVia: 'other',
      lines: [{ title: 'Custom shelf, Walnut' }, { title: 'Custom shelf, Oak' }],
    })
  })

  test('no paid row is a problem', () => {
    expect(orderFromLink([paidRow({ status: 'open' }), paidRow({ optionNumber: 2, status: 'revoked' })])).toEqual({ problem: 'This link is not paid.' })
    expect(orderFromLink([])).toEqual({ problem: 'This link is not paid.' })
  })

  test('a paid row with no paid day in labs is a problem, not today', () => {
    expect(orderFromLink([paidRow({ paidAt: null })])).toEqual({ problem: 'Labs has no paid day for this link.' })
  })

  test('another currency is a problem', () => {
    expect(orderFromLink([paidRow({ currency: 'CAD' })])).toEqual({ problem: 'This link is not in US dollars.' })
  })

  test('a design admin does not know is a problem', () => {
    expect(orderFromLink([paidRow({ variant: 'bench' })])).toEqual({ problem: 'This link holds a design admin cannot read.' })
  })

  test('an invoice whose lines cannot be read is a problem, not a guess', () => {
    const unreadable = [
      null,
      'lines',
      invoice({ items: [] }),
      invoice({ items: 'none' }),
      invoice({ items: [{ description: '', quantity: 1, unitCents: 100 }] }),
      invoice({ items: [{ description: 'Sheet', quantity: 0, unitCents: 100 }] }),
      invoice({ items: [{ description: 'Sheet', quantity: 1.5, unitCents: 100 }] }),
      invoice({ items: [{ description: 'Sheet', quantity: 1, unitCents: 10.5 }] }),
      invoice({ items: [{ description: 'Sheet', quantity: 1, unitCents: -100 }] }),
      invoice({ items: [{ description: 'Sheet', quantity: 1000, unitCents: 100 }] }),
      invoice({ items: [{ description: 'x'.repeat(501), quantity: 1, unitCents: 100 }] }),
    ]
    for (const render of unreadable) {
      expect(orderFromLink([invoiceRow({ render })]), JSON.stringify(render)).toEqual({ problem: 'This invoice\'s lines cannot be read.' })
    }
  })

  test('an invoice whose lines do not add up to its price is a problem', () => {
    expect(orderFromLink([invoiceRow({ priceCents: 50_499 })])).toEqual({ problem: 'This invoice\'s lines do not add up to its price.' })
  })

  test('more than an order can hold is a problem', () => {
    expect(orderFromLink([paidRow({ priceCents: MAX_ORDER_CENTS, shippingCents: 1 })])).toEqual({ problem: 'That is more than an order can hold.' })
    expect(orderFromLink([paidRow({ priceCents: MAX_ORDER_CENTS - 4_000 })])).toMatchObject({ shippingCents: 4_000 })
  })

  test('the name is trimmed; one an order cannot hold is a problem', () => {
    expect(orderFromLink([paidRow({ customerName: `  ${NAME} ` })])).toMatchObject({ customerName: NAME })
    expect(orderFromLink([paidRow({ customerName: '  ' })])).toEqual({ problem: 'This link has no customer name.' })
    expect(orderFromLink([paidRow({ customerName: 'x'.repeat(201) })])).toEqual({ problem: 'The customer\'s name is too long for an order.' })
  })

  test('an email that is not one an order takes is left empty', () => {
    expect(orderFromLink([paidRow({ customerEmail: null })])).toMatchObject({ customerEmail: '' })
    expect(orderFromLink([paidRow({ customerEmail: 'not an email' })])).toMatchObject({ customerEmail: '' })
    expect(orderFromLink([paidRow({ customerEmail: ' Test@Example.com ' })])).toMatchObject({ customerEmail: 'Test@Example.com' })
  })
})

describe('labsOrdersAddress', () => {
  test('labs\' orders page on the origin the environment names', () => {
    expect(labsOrdersAddress('https://labs.example.test')).toBe('https://labs.example.test/orders')
    expect(labsOrdersAddress('https://labs.example.test/')).toBe('https://labs.example.test/orders')
  })
  test('none, or one that is not an http address, is no button', () => {
    expect(labsOrdersAddress(undefined)).toBeNull()
    expect(labsOrdersAddress('')).toBeNull()
    expect(labsOrdersAddress('javascript:alert(1)')).toBeNull()
  })
})
