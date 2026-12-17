// @vitest-environment node
import { linkCustomerName, linkFingerprint, linkUnchanged, planLink, type LinkRow } from './link'

export const shelfRow = (over: Partial<LinkRow> = {}): LinkRow => ({
  token: 'AbCdEfGhIjKlMnOpQrStUv', optionNumber: 1, status: 'open', customerName: 'Link Customer', customerEmail: 'link.customer@example.test', priceCents: 120_000, currency: 'USD',
  shippingCents: null, shippingWeightLb: 45, shipsLike: 'The Tall Standard', shipsLikeVariantId: 'v-ship', variant: 'console', finish: 'Walnut', designName: 'Tall Wave', render: { width: 48 }, revokedAt: null, ...over,
})

export const invoiceRow = (over: Partial<LinkRow> = {}): LinkRow =>
  shelfRow({
    variant: 'materials', finish: 'Birch', designName: null, priceCents: 25_000, shippingCents: null,
    render: { version: 1, title: 'Baltic Birch', items: [{ description: 'Baltic Birch Plywood 4x8', quantity: 5, unitCents: 4_000 }, { description: 'Edge banding', quantity: 2, unitCents: 2_500 }], sheet: null, delivery: 'none' },
    ...over,
  })

describe('a shelf option', () => {
  test('is one line at its price: the design name, then the variant and finish as the variant title, a thing to build', () => {
    const plan = planLink([shelfRow()], 1)
    expect(plan.kind).toBe('ok')
    if (plan.kind !== 'ok') return
    expect(plan.offer.lines).toEqual([{ variantId: null, productId: null, title: 'Tall Wave', variantTitle: 'Console / Walnut', collection: 'Warped', quantity: 1, unitCents: 120_000, fromStock: false, imageSrc: null }])
    expect(plan.offer).toMatchObject({ subtotalCents: 120_000, delivery: 'ship', shipping: { mode: 'calculated', shipsLikeVariantId: 'v-ship' }, customerName: 'Link Customer', customerEmail: 'link.customer@example.test' })
  })

  test('without a design name the line is named as an order made from a link is: "Custom console"', () => {
    const plan = planLink([shelfRow({ designName: '  ' })], 1)
    expect(plan.kind === 'ok' && plan.offer.lines[0].title).toBe('Custom console')
  })

  test('its shipping follows the row: none stored is calculated, 0 is free, an amount is fixed', () => {
    const mode = (shippingCents: unknown) => {
      const plan = planLink([shelfRow({ shippingCents })], 1)
      return plan.kind === 'ok' ? plan.offer.shipping : plan.kind
    }
    expect(mode(null)).toEqual({ mode: 'calculated', shipsLikeVariantId: 'v-ship' })
    expect(mode(0)).toEqual({ mode: 'free' })
    expect(mode(18_500)).toEqual({ mode: 'fixed', amountCents: 18_500 })
    // a numeric column's text is read, a decimal is not guessed at
    expect(mode('18500')).toEqual({ mode: 'fixed', amountCents: 18_500 })
    expect(mode('185.00')).toBe('not_found')
    expect(mode(-5)).toBe('not_found')
  })

  test('the option is found by its number, not its place', () => {
    const rows = [shelfRow({ optionNumber: 2, priceCents: 90_000 }), shelfRow({ optionNumber: 5, priceCents: 150_000 })]
    expect(planLink(rows, 5)).toMatchObject({ kind: 'ok', offer: { subtotalCents: 150_000 } })
    expect(planLink(rows, 2)).toMatchObject({ kind: 'ok', offer: { subtotalCents: 90_000 } })
    expect(planLink(rows, 1)).toEqual({ kind: 'not_found' })
    expect(planLink(rows, 0)).toEqual({ kind: 'not_found' })
  })
})

describe('an invoice', () => {
  test('is its own lines, from stock, and delivery none is the pickup shape', () => {
    const plan = planLink([invoiceRow()], 1)
    expect(plan.kind).toBe('ok')
    if (plan.kind !== 'ok') return
    expect(plan.offer.lines).toEqual([
      { variantId: null, productId: null, title: 'Baltic Birch Plywood 4x8', variantTitle: '', collection: '', quantity: 5, unitCents: 4_000, fromStock: true, imageSrc: null },
      { variantId: null, productId: null, title: 'Edge banding', variantTitle: '', collection: '', quantity: 2, unitCents: 2_500, fromStock: true, imageSrc: null },
    ])
    expect(plan.offer).toMatchObject({ subtotalCents: 25_000, delivery: 'pickup', shipping: { mode: 'pickup' } })
  })

  test('with fixed delivery it ships at the row\'s amount (0 is free); a fixed delivery with no amount is not payable', () => {
    const fixed = (shippingCents: unknown) => {
      const row = invoiceRow({ shippingCents })
      ;(row.render as { delivery: string }).delivery = 'fixed'
      const plan = planLink([row], 1)
      return plan.kind === 'ok' ? { shipping: plan.offer.shipping, delivery: plan.offer.delivery } : plan.kind
    }
    expect(fixed(4_000)).toEqual({ shipping: { mode: 'fixed', amountCents: 4_000 }, delivery: 'ship' })
    expect(fixed(0)).toEqual({ shipping: { mode: 'free' }, delivery: 'ship' })
    expect(fixed(null)).toBe('not_found')
  })

  test('lines that do not add up to the price, or cannot be read, are not payable', () => {
    expect(planLink([invoiceRow({ priceCents: 24_999 })], 1)).toEqual({ kind: 'not_found' })
    expect(planLink([invoiceRow({ render: { items: [], delivery: 'none' } })], 1)).toEqual({ kind: 'not_found' })
    expect(planLink([invoiceRow({ render: 'not json' })], 1)).toEqual({ kind: 'not_found' })
    expect(planLink([invoiceRow({ render: { items: [{ description: 'x', quantity: 1.5, unitCents: 25_000 }], delivery: 'none' } })], 1)).toEqual({ kind: 'not_found' })
  })

  test('the render may come as text, as a jsonb cast to text does', () => {
    const row = invoiceRow()
    const text = invoiceRow({ render: JSON.stringify(row.render) })
    expect(planLink([text], 1).kind).toBe('ok')
    expect(linkFingerprint(text)).toBe(linkFingerprint(row))
  })
})

describe('what is refused, all the same', () => {
  test('no rows, a revoked option, one that is not open, a revoked_at, another currency, a price that cannot be charged or read, a design admin cannot read', () => {
    const refused = [
      planLink([], 1),
      planLink([shelfRow({ status: 'revoked' })], 1),
      planLink([shelfRow({ status: 'draft' })], 1),
      planLink([shelfRow({ revokedAt: new Date('2026-12-01T10:00:00Z') })], 1),
      planLink([shelfRow({ currency: 'CAD' })], 1),
      planLink([shelfRow({ priceCents: 49 })], 1),
      planLink([shelfRow({ priceCents: 1_000_000_000 })], 1),
      planLink([shelfRow({ priceCents: '12.50' })], 1),
      planLink([shelfRow({ priceCents: null })], 1),
      planLink([shelfRow({ variant: 'chair' })], 1),
      planLink([shelfRow({ shippingCents: 999_999_990 })], 1),
    ]
    for (const plan of refused) expect(plan).toEqual({ kind: 'not_found' })
  })

  test('a currency in lower case is dollars', () => {
    expect(planLink([shelfRow({ currency: 'usd' })], 1).kind).toBe('ok')
  })

  test('any paid row closes the link, whichever option is asked for (labs closes the others when one is paid)', () => {
    const rows = [shelfRow({ optionNumber: 1, status: 'paid' }), shelfRow({ optionNumber: 2, status: 'revoked' })]
    expect(planLink(rows, 1)).toEqual({ kind: 'closed' })
    expect(planLink(rows, 2)).toEqual({ kind: 'closed' })
    expect(planLink(rows, 9)).toEqual({ kind: 'closed' })
  })
})

describe('the fingerprint', () => {
  const base = shelfRow()

  test('is the same for the same link, whatever its customer or notes (they are not in it)', () => {
    expect(linkFingerprint(base)).toBe(linkFingerprint(shelfRow({ customerName: 'Someone Else', customerEmail: null, designName: 'Renamed' })))
    expect(linkFingerprint(base)).toMatch(/^[0-9a-f]{64}$/)
  })

  test.each([
    ['price', { priceCents: 120_100 }],
    ['currency', { currency: 'CAD' }],
    ['shipping amount', { shippingCents: 1_000 }],
    ['shipping weight', { shippingWeightLb: 50 }],
    ['ships like', { shipsLike: 'The Short Standard' }],
    ['ships like variant', { shipsLikeVariantId: 'v-other' }],
    ['variant', { variant: 'standard' }],
    ['finish', { finish: 'Oak' }],
    ['render', { render: { width: 49 } }],
    ['status', { status: 'revoked' }],
    ['revoked at', { revokedAt: new Date('2026-12-01T10:00:00Z') }],
  ] as [string, Partial<LinkRow>][])('changes with the %s', (_, change) => {
    expect(linkFingerprint(shelfRow(change))).not.toBe(linkFingerprint(base))
  })

  test('does not depend on the order of a render\'s keys, nor on how a time is given', () => {
    expect(linkFingerprint(shelfRow({ render: { a: 1, b: { c: 2, d: 3 } } }))).toBe(linkFingerprint(shelfRow({ render: { b: { d: 3, c: 2 }, a: 1 } })))
    expect(linkFingerprint(shelfRow({ revokedAt: new Date('2026-12-01T10:00:00Z') }))).toBe(linkFingerprint(shelfRow({ revokedAt: '2026-12-01T10:00:00.000Z' })))
  })

  test('linkUnchanged: the same row, yes; re-priced, revoked, paid by hand, gone, or no fingerprint kept, no', () => {
    const print = linkFingerprint(base)
    expect(linkUnchanged([base], 1, print)).toBe(true)
    expect(linkUnchanged([shelfRow({ priceCents: 1 })], 1, print)).toBe(false)
    expect(linkUnchanged([shelfRow({ status: 'revoked' })], 1, print)).toBe(false)
    expect(linkUnchanged([shelfRow({ status: 'paid' })], 1, print)).toBe(false)
    expect(linkUnchanged([shelfRow({ optionNumber: 2 })], 1, print)).toBe(false)
    expect(linkUnchanged([], 1, print)).toBe(false)
    expect(linkUnchanged([base], 1, null)).toBe(false)
  })
})

test('the customer name for an order is the option\'s row, else the first row', () => {
  expect(linkCustomerName([shelfRow({ optionNumber: 1, customerName: 'A  B' }), shelfRow({ optionNumber: 2, customerName: 'C' })], 2)).toBe('C')
  expect(linkCustomerName([shelfRow({ customerName: ' A   B ' })], 7)).toBe('A B')
  expect(linkCustomerName([], 1)).toBe('')
})
