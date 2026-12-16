import { render, screen, within } from '@testing-library/react'
import DisplayDemo from './demos/DisplayDemo'
import Receipt from './Receipt'

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

const lines = [
  { key: 'a', title: 'Tiled side table', detail: '2 × $450.00', amount: '$900.00' },
  { key: 'b', title: 'Tiled side table', amount: '$450.00' },
]
const totals = [
  { label: 'Shipping', amount: '$125.00' },
  { label: 'Total', amount: '$1,475.00', strong: true },
]

test('Receipt lists each line with its amount, in order, then the totals', () => {
  render(<Receipt label="What you are paying for" lines={lines} totals={totals} />)
  const list = screen.getByRole('list', { name: 'What you are paying for' })
  const items = within(list).getAllByRole('listitem')
  expect(items.map((item) => item.textContent)).toEqual(['Tiled side table2 × $450.00$900.00', 'Tiled side table$450.00'])
  expect(screen.getByText('$900.00').className).toContain('tabular-nums')
  // The totals are a description list: each label its term
  const terms = screen.getAllByRole('term').map((term) => term.textContent)
  expect(terms).toEqual(['Shipping', 'Total'])
  expect(screen.getAllByRole('definition').map((d) => d.textContent)).toEqual(['$125.00', '$1,475.00'])
})

test('Receipt draws the strong total heavier, and lines of the same title side by side without a clash', () => {
  const error = vi.spyOn(console, 'error')
  render(<Receipt label="Order" lines={lines} totals={totals} />)
  expect(screen.getByText('$1,475.00').className).toContain('font-bold')
  expect(screen.getByText('$125.00').className).not.toContain('font-bold')
  expect(error).not.toHaveBeenCalled()
  error.mockRestore()
})

test('a long title wraps beside its amount, never pushing it out', () => {
  render(<Receipt label="Order" lines={[{ key: 'x', title: 'A'.repeat(300), amount: '$1.00' }]} totals={[]} />)
  const title = screen.getByText('A'.repeat(300))
  expect(title.className).toContain('break-words')
  expect(title.parentElement!.className).toContain('min-w-0')
})

test('DisplayDemo shows a Receipt', () => {
  render(<DisplayDemo />)
  expect(screen.getByRole('heading', { level: 2, name: 'Receipt' })).toBeInTheDocument()
  expect(screen.getByRole('list', { name: 'Order #1042' })).toBeInTheDocument()
})
