import { filterHref, readFilter } from './filter'

test('no address is this year, every month, every category, everyone', () => {
  expect(readFilter({}, 2026)).toEqual({ year: 2026, month: null, category: null, paidBy: null })
})

test('the address sets each part; year=all is every year', () => {
  expect(readFilter({ year: '2025', month: '12', category: 'Materials', paidBy: 'Dylan' }, 2026)).toEqual({ year: 2025, month: 12, category: 'Materials', paidBy: 'Dylan' })
  expect(readFilter({ year: 'all' }, 2026).year).toBeNull()
})

test('nonsense in the address falls back to the defaults', () => {
  expect(readFilter({ year: 'x', month: '13', category: '', paidBy: ['a', 'b'] }, 2026)).toEqual({ year: 2026, month: null, category: null, paidBy: null })
  expect(readFilter({ month: '0' }, 2026).month).toBeNull()
  expect(readFilter({ year: '1999' }, 2026).year).toBe(2026)
})

test('filterHref writes only what differs from the defaults, and reads back the same', () => {
  expect(filterHref({ year: 2026, month: null, category: null, paidBy: null }, 2026)).toBe('/expenses')
  const href = filterHref({ year: null, month: 3, category: 'Bank & Fees', paidBy: 'Thomas' }, 2026)
  expect(href).toBe('/expenses?year=all&month=3&category=Bank+%26+Fees&paidBy=Thomas')
  const params = Object.fromEntries(new URL(href, 'http://x').searchParams)
  expect(readFilter(params, 2026)).toEqual({ year: null, month: 3, category: 'Bank & Fees', paidBy: 'Thomas' })
})
