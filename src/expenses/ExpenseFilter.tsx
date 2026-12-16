'use client'

import { useRouter } from 'next/navigation'
import Select from '@/kit/Select'
import { filterHref, type ExpenseFilter as Filter } from './filter'

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const MONTH_OPTIONS = MONTHS.map((label, i) => ({ value: String(i + 1), label }))
const named = (names: readonly string[]) => names.map((name) => ({ value: name, label: name }))

/** Year, month, category and who paid, kept in the address: a change is a new address, which the page reads on the server. */
export default function ExpenseFilter({
  filter,
  years,
  categories,
  paidBy,
  thisYear,
}: {
  filter: Filter
  years: readonly number[]
  categories: readonly string[]
  paidBy: readonly string[]
  thisYear: number
}) {
  const router = useRouter()
  const go = (change: Partial<Filter>) => router.push(filterHref({ ...filter, ...change }, thisYear))
  return (
    <div className="grid grid-cols-4 gap-4">
      <Select
        label="Year"
        placeholder="All years"
        value={filter.year === null ? null : String(filter.year)}
        options={years.map((y) => ({ value: String(y), label: String(y) }))}
        onChange={(year) => go({ year: year === null ? null : Number(year) })}
      />
      <Select
        label="Month"
        placeholder="All months"
        value={filter.month === null ? null : String(filter.month)}
        options={MONTH_OPTIONS}
        onChange={(month) => go({ month: month === null ? null : Number(month) })}
      />
      <Select label="Category" placeholder="All categories" value={filter.category} options={named(categories)} onChange={(category) => go({ category })} />
      <Select label="Paid by" placeholder="Anyone" value={filter.paidBy} options={named(paidBy)} onChange={(paidBy) => go({ paidBy })} />
    </div>
  )
}
