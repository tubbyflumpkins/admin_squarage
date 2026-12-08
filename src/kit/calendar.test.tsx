import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CalendarDemo from './demos/CalendarDemo'
import MonthGrid from './MonthGrid'
import WeekColumns from './WeekColumns'

afterEach(() => vi.restoreAllMocks())

const days = () => screen.getAllByRole('group').filter((g) => /day,/.test(g.getAttribute('aria-label') ?? ''))

function busy(onSelect = vi.fn()) {
  return Array.from({ length: 6 }, (_, i) => ({ key: `k${i}`, label: `Item ${i + 1}`, time: i === 0 ? '9am' : undefined, onSelect }))
}

test('MonthGrid starts each week on Monday and shows whole weeks', () => {
  render(<MonthGrid month="2026-12-15" today="2026-12-07" items={{}} />)
  const cells = days()
  expect(cells).toHaveLength(35)
  expect(cells[0]).toHaveAttribute('aria-label', 'Monday, November 30')
  expect(cells[34]).toHaveAttribute('aria-label', 'Sunday, January 3')
  expect(screen.getAllByText(/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)$/).map((e) => e.textContent)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'])
})

test('MonthGrid has six rows at most, and four when the month fits them', () => {
  const { unmount } = render(<MonthGrid month="2026-08-01" today="2026-12-07" items={{}} />)
  expect(days()).toHaveLength(42)
  unmount()
  render(<MonthGrid month="2027-02-01" today="2026-12-07" items={{}} />)
  expect(days()).toHaveLength(28)
})

test('MonthGrid marks today in green, and quiets the days outside the month', () => {
  render(<MonthGrid month="2026-12-01" today="2026-12-07" items={{}} />)
  const today = screen.getByRole('group', { name: 'Monday, December 7' })
  expect(today).toHaveAttribute('aria-current', 'date')
  expect(within(today).getByText('7').className).toContain('bg-squarage-green')
  expect(days().filter((d) => d.hasAttribute('aria-current'))).toHaveLength(1)
  const outside = within(screen.getByRole('group', { name: 'Monday, November 30' })).getByText('30')
  expect(outside.className).toContain('text-squarage-black/25')
})

test('MonthGrid shows four items a day, then "2 more", which selects the day', async () => {
  const onSelectDay = vi.fn()
  render(<MonthGrid month="2026-12-01" today="2026-12-07" items={{ '2026-12-09': busy() }} onSelectDay={onSelectDay} />)
  const day = screen.getByRole('group', { name: 'Wednesday, December 9' })
  expect(within(day).getByRole('button', { name: '9am Item 1' })).toBeInTheDocument()
  expect(within(day).getByRole('button', { name: 'Item 4' })).toBeInTheDocument()
  expect(within(day).queryByText('Item 5')).toBeNull()
  await userEvent.click(within(day).getByRole('button', { name: '2 more' }))
  expect(onSelectDay).toHaveBeenCalledWith('2026-12-09', 'more')
})

test("MonthGrid: an item's onSelect does not also select its day; the day itself does", async () => {
  const onSelect = vi.fn()
  const onSelectDay = vi.fn()
  render(<MonthGrid month="2026-12-01" today="2026-12-07" items={{ '2026-12-09': busy(onSelect).slice(0, 1) }} onSelectDay={onSelectDay} />)
  await userEvent.click(screen.getByRole('button', { name: '9am Item 1' }))
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelectDay).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Select Thursday, December 10' }))
  expect(onSelectDay).toHaveBeenCalledWith('2026-12-10', 'day')
})

test('MonthGrid draws a quiet item quietly, and with no onSelect an item is not a button', () => {
  render(<MonthGrid month="2026-12-01" today="2026-12-07" items={{ '2026-12-09': [{ key: 'a', label: 'A task', quiet: true }] }} />)
  expect(screen.getByText('A task').closest('span[class*="text-squarage-black/50"]')).not.toBeNull()
  expect(screen.queryAllByRole('button')).toHaveLength(0)
})

test('WeekColumns shows seven days from Monday, every item listed, today marked', () => {
  render(<WeekColumns weekStart="2026-12-07" today="2026-12-09" items={{ '2026-12-09': busy() }} />)
  const cells = days()
  expect(cells.map((c) => c.getAttribute('aria-label'))).toEqual([
    'Monday, December 7', 'Tuesday, December 8', 'Wednesday, December 9', 'Thursday, December 10', 'Friday, December 11', 'Saturday, December 12', 'Sunday, December 13',
  ])
  for (let i = 1; i <= 6; i++) expect(within(cells[2]).getByText(`Item ${i}`)).toBeInTheDocument()
  expect(cells[2]).toHaveAttribute('aria-current', 'date')
  expect(within(cells[2]).getByText('9').className).toContain('bg-squarage-green')
})

test("WeekColumns: an item's onSelect does not also select its day; the day itself does", async () => {
  const onSelect = vi.fn()
  const onSelectDay = vi.fn()
  render(<WeekColumns weekStart="2026-12-07" today="2026-12-09" items={{ '2026-12-09': busy(onSelect) }} onSelectDay={onSelectDay} />)
  await userEvent.click(screen.getByRole('button', { name: 'Item 6' }))
  expect(onSelect).toHaveBeenCalledTimes(1)
  expect(onSelectDay).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Select Friday, December 11' }))
  expect(onSelectDay).toHaveBeenCalledWith('2026-12-11', 'day')
})

test('CalendarDemo renders no h1 and logs no errors', () => {
  const err = vi.spyOn(console, 'error')
  render(<CalendarDemo />)
  expect(screen.queryAllByRole('heading', { level: 1 })).toHaveLength(0)
  expect(screen.getByRole('heading', { level: 2, name: 'Month grid' })).toBeInTheDocument()
  expect(screen.getByRole('heading', { level: 2, name: 'Week columns' })).toBeInTheDocument()
  expect(err).not.toHaveBeenCalled()
})
