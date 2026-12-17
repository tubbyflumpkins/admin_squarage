// @vitest-environment node
import { PgDialect } from 'drizzle-orm/pg-core'
import { linkRowOf, linkRowsStatement, orderOfLinkStatement, productOfVariantStatement } from './linkRead'

const query = (statement: Parameters<PgDialect['sqlToQuery']>[0]) => {
  const { sql, params } = new PgDialect().sqlToQuery(statement)
  return { sql: sql.replace(/\s+/g, ' ').trim(), params }
}

test('the link is read by its token, as text where a driver\'s own reading could differ, and never svg_preview or the whole design', () => {
  const { sql, params } = query(linkRowsStatement('tok'))
  expect(params).toEqual(['tok'])
  expect(sql).toMatch(/^select /)
  expect(sql).toContain('from shared_designs s where s.token = $1')
  expect(sql).toContain("s.design->>'name'")
  expect(sql).not.toMatch(/svg_preview|s\.design,|s\.design |insert|update|delete/)
  for (const column of ['price_cents::text', 'shipping_cents::text', 'shipping_weight_lb::text', 'render::text', 'revoked_at::text']) expect(sql).toContain(column)
})

test('the order that holds a link, and a variant\'s product, are read by id', () => {
  expect(query(orderOfLinkStatement('tok'))).toEqual({ sql: 'select o.checkout_id, o.status_token from orders o where o.share_token = $1 limit 1', params: ['tok'] })
  expect(query(productOfVariantStatement('v1'))).toEqual({ sql: 'select v.product_id from catalog_variants v where v.id = $1 limit 1', params: ['v1'] })
})

describe('a row as the statement answers it', () => {
  const FOUND = {
    token: 'tok', option_number: 2, status: 'open', customer_name: 'Pat', customer_email: null, price_cents: '120000', currency: 'USD', shipping_cents: null, shipping_weight_lb: '45',
    ships_like: 'Tall', ships_like_variant_id: 'v1', variant: 'console', finish: 'Walnut', design_name: 'Wave', render: '{"width":48}', revoked_at: null,
  }

  test('is a LinkRow', () => {
    expect(linkRowOf(FOUND)).toEqual({
      token: 'tok', optionNumber: 2, status: 'open', customerName: 'Pat', customerEmail: null, priceCents: '120000', currency: 'USD', shippingCents: null, shippingWeightLb: '45',
      shipsLike: 'Tall', shipsLikeVariantId: 'v1', variant: 'console', finish: 'Walnut', designName: 'Wave', render: '{"width":48}', revokedAt: null,
    })
  })

  test('is null when it is not one', () => {
    for (const bad of [null, 'text', {}, { ...FOUND, token: 5 }, { ...FOUND, option_number: 'x' }, { ...FOUND, status: null }]) expect(linkRowOf(bad)).toBeNull()
  })
})
