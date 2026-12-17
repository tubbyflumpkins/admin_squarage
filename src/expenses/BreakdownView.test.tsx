import { render, screen, within } from '@testing-library/react'
import { breakdown } from './breakdown'
import BreakdownView from './BreakdownView'
import type { ExpenseRow } from './expense'

const rows: ExpenseRow[] = [
  { id: 'e1', day: '2026-03-02', name: 'Plywood', vendor: '', category: 'Materials', paidBy: 'Squarage', costCents: -123456 },
  { id: 'e2', day: '2026-02-10', name: 'Bits', vendor: '', category: 'Tools', paidBy: 'Dylan', costCents: -2550 },
  { id: 'e3', day: '2026-02-11', name: 'Payout', vendor: '', category: 'Revenue', paidBy: 'Revenue', costCents: 50000 },
]

test('the bars say whole dollars, the tables under them the cent, with each share of the total', () => {
  render(<BreakdownView data={breakdown(rows, 'this-year', '2026-03-14')} periodName="2026" />)
  const byCategory = screen.getByRole('list', { name: 'Money out by category, 2026' })
  expect(within(byCategory).getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['Materials: $1,235', 'Tools: $26'])
  const table = screen.getAllByRole('table')[0]
  expect(within(table).getByText('$1,234.56')).toBeInTheDocument()
  expect(within(table).getByText('98%')).toBeInTheDocument()
  expect(within(table).getByText('2%')).toBeInTheDocument()
  expect(screen.getByRole('list', { name: 'Money out by who paid, 2026' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 3, name: 'Month by month' })).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Spent, Mar: $1,235' })).toBeInTheDocument()
  expect(screen.getByText('$1,260.06')).toBeInTheDocument()
  expect(screen.getByText('$500.00')).toBeInTheDocument()
  expect(screen.getByText('2 expenses, 2026')).toBeInTheDocument()
})

test('a single month has no timeline, and a period with no money out says so', () => {
  render(<BreakdownView data={breakdown(rows, 'this-month', '2026-03-14')} periodName="March 2026" />)
  expect(screen.queryByRole('heading', { level: 3, name: 'Month by month' })).toBeNull()
  render(<BreakdownView data={breakdown(rows, 'last-year', '2026-03-14')} periodName="2025" />)
  expect(screen.getByText('No money out in 2025.')).toBeInTheDocument()
})
