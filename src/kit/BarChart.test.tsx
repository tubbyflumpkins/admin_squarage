import { render, screen, within } from '@testing-library/react'
import BarChart from './BarChart'
import DisplayDemo from './demos/DisplayDemo'
import { formatMoney } from './money'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const SERIES = [{ name: 'Revenue', tone: 'green' as const }, { name: 'Expenses', tone: 'neutral' as const }]
const year = (values: (i: number) => [number, number]) => MONTHS.map((label, i) => ({ label, values: values(i) }))

afterEach(() => vi.restoreAllMocks())
// jsdom has no ResizeObserver; the demo's logo measures itself with one
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

test('a bar for every value, each named for its series, its group and its formatted value', () => {
  render(<BarChart label="Revenue and expenses by month" series={SERIES} groups={year((i) => [i * 10000, 5000])} format={formatMoney} />)
  expect(screen.getByRole('figure', { name: 'Revenue and expenses by month' })).toBeInTheDocument()
  expect(screen.getAllByRole('img')).toHaveLength(24)
  expect(screen.getByRole('img', { name: 'Revenue, Mar: $200' })).toBeInTheDocument()
  expect(screen.getByRole('img', { name: 'Expenses, Mar: $50' })).toBeInTheDocument()
  // each group is named, and holds its own two bars
  const december = screen.getByRole('group', { name: 'Dec' })
  expect(within(december).getAllByRole('img').map((bar) => bar.getAttribute('aria-label'))).toEqual(['Revenue, Dec: $1,100', 'Expenses, Dec: $50'])
})

test('both series share one scale: the largest value of either is the full height', () => {
  render(<BarChart label="Chart" series={SERIES} groups={[{ label: 'Jan', values: [5000, 20000] }, { label: 'Feb', values: [10000, 0] }]} format={formatMoney} />)
  const height = (name: string) => screen.getByRole('img', { name }).style.height
  expect(height('Expenses, Jan: $200')).toBe('100%')
  expect(height('Revenue, Jan: $50')).toBe('25%')
  expect(height('Revenue, Feb: $100')).toBe('50%')
  expect(height('Expenses, Feb: $0')).toBe('0%')
})

test('a legend names each series beside its swatch', () => {
  render(<BarChart label="Chart" series={SERIES} groups={year(() => [1, 1])} format={formatMoney} />)
  const legend = screen.getByRole('list', { name: 'Legend' })
  expect(within(legend).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Revenue', 'Expenses'])
})

test('hovering or focusing a group shows its values; the panel is hidden from a screen reader, which reads the bars', () => {
  render(<BarChart label="Chart" series={SERIES} groups={[{ label: 'Jan', values: [133500, 2000] }]} format={formatMoney} />)
  const group = screen.getByRole('group', { name: 'Jan' })
  expect(group).toHaveAttribute('tabindex', '0')
  const panel = group.querySelector('[aria-hidden="true"][data-values]')!
  expect(panel.textContent).toContain('Revenue$1,335')
  expect(panel.textContent).toContain('Expenses$20')
  expect(panel.className).toContain('group-hover:visible')
  expect(panel.className).toContain('group-focus-visible:visible')
})

test('zero everywhere draws flat bars, not an error', () => {
  const error = vi.spyOn(console, 'error')
  render(<BarChart label="Chart" series={SERIES} groups={year(() => [0, 0])} format={formatMoney} />)
  const bars = screen.getAllByRole('img')
  expect(bars).toHaveLength(24)
  for (const bar of bars) expect(bar.style.height).toBe('0%')
  expect(screen.getByRole('img', { name: 'Revenue, Jan: $0' })).toBeInTheDocument()
  expect(error).not.toHaveBeenCalled()
})

test('a small value is never drawn as nothing', () => {
  render(<BarChart label="Chart" series={SERIES} groups={[{ label: 'Jan', values: [1, 1_000_000] }]} format={formatMoney} />)
  expect(screen.getByRole('img', { name: 'Revenue, Jan: $0.01' }).style.minHeight).toBe('2px')
})

test('DisplayDemo shows a bar chart of twelve months, two series', () => {
  render(<DisplayDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Bar chart' })).toBeInTheDocument()
  expect(within(screen.getByRole('figure')).getAllByRole('group')).toHaveLength(12)
})

test("a month's panel stays inside the chart: the first half's open rightward, the rest leftward", () => {
  render(<BarChart label="Chart" series={SERIES} groups={year(() => [1, 1])} format={formatMoney} />)
  const panelOf = (name: string) => screen.getByRole('group', { name }).querySelector('[data-values]')!.className.split(/\s+/)
  expect(panelOf('Jan')).toContain('left-0')
  expect(panelOf('Jun')).toContain('left-0')
  expect(panelOf('Jul')).toContain('right-0')
  expect(panelOf('Dec')).toContain('right-0')
})
