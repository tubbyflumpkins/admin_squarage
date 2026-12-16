/** What the expenses page shows, kept in its address: a year (null: every year), a month 1 to 12 (null: every month), a category, who paid. */
export type ExpenseFilter = { year: number | null; month: number | null; category: string | null; paidBy: string | null }

type Params = Record<string, string | string[] | undefined>

function one(value: string | string[] | undefined): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null
}

/** The filter in an address. No year is this year; `year=all` is every year; anything unreadable is the default. */
export function readFilter(params: Params, thisYear: number): ExpenseFilter {
  const year = one(params.year)
  const month = one(params.month)
  const monthNumber = month !== null && /^\d{1,2}$/.test(month) ? Number(month) : null
  return {
    year: year === 'all' ? null : year !== null && /^\d{4}$/.test(year) && Number(year) >= 2000 && Number(year) <= 2100 ? Number(year) : thisYear,
    month: monthNumber !== null && monthNumber >= 1 && monthNumber <= 12 ? monthNumber : null,
    category: one(params.category),
    paidBy: one(params.paidBy),
  }
}

/** The address of a filter, with only what differs from the defaults. */
export function filterHref(filter: ExpenseFilter, thisYear: number): string {
  const params = new URLSearchParams()
  if (filter.year === null) params.set('year', 'all')
  else if (filter.year !== thisYear) params.set('year', String(filter.year))
  if (filter.month !== null) params.set('month', String(filter.month))
  if (filter.category !== null) params.set('category', filter.category)
  if (filter.paidBy !== null) params.set('paidBy', filter.paidBy)
  const query = params.toString()
  return query ? `/expenses?${query}` : '/expenses'
}
