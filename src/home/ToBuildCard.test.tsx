import { render, screen, within } from '@testing-library/react'
import type { ScheduleRow } from '@/orders/queries'
import ToBuildCard from './ToBuildCard'

const TODAY = '2026-12-10'
const line = (over: Partial<ScheduleRow> = {}): ScheduleRow => ({
  itemId: 'i1', orderId: 'o1', orderNumber: 23, customerName: 'Sarah K.', title: 'Mateo chair', quantity: 4, fromStock: false, state: 'to_build',
  paidDay: '2026-12-05', dueDay: '2027-01-04', refunded: false, ...over,
})

test('the card lists each line to build: the item, the customer and when it is due; a row opens its order and the title the Schedule', () => {
  render(<ToBuildCard rows={[line(), line({ itemId: 'i2', orderId: 'o2', customerName: 'Ana R.', title: 'Chuck', quantity: 1, dueDay: '2026-12-01', state: 'building' })]} today={TODAY} />)
  expect(screen.getByRole('link', { name: 'To build' })).toHaveAttribute('href', '/orders/schedule')
  expect(screen.getByRole('link', { name: '4 × Mateo chair' })).toHaveAttribute('href', '/orders/o1')
  const row = screen.getByRole('link', { name: 'Chuck' }).closest('[role="row"]') as HTMLElement
  expect(screen.getByRole('link', { name: 'Chuck' })).toHaveAttribute('href', '/orders/o2')
  expect(within(row).getByText('Ana R.')).toBeInTheDocument()
  // past its day and still being built: the overdue colour
  expect(within(row).getByText('Dec 1').className).toContain('text-squarage-red')
  expect(screen.getByText('Jan 4, 2027').className).not.toContain('text-squarage-red')
  // read only: nothing to press but the links
  expect(screen.queryAllByRole('button')).toEqual([])
  expect(screen.queryAllByRole('combobox')).toEqual([])
})

test('a line of an order Stripe refunded in full is still listed, with a Refunded pill', () => {
  render(<ToBuildCard rows={[line({ refunded: true }), line({ itemId: 'i2', orderId: 'o2', title: 'Chuck', quantity: 1 })]} today={TODAY} />)
  const row = (name: RegExp) => screen.getByRole('link', { name }).closest('[role="row"]') as HTMLElement
  expect(within(row(/Mateo chair/)).getByText('Refunded')).toBeInTheDocument()
  expect(within(row(/^Chuck$/)).queryByText('Refunded')).toBeNull()
})

test('with nothing to build the card says so', () => {
  render(<ToBuildCard rows={[]} today={TODAY} />)
  expect(screen.getByText('Nothing to build.')).toBeInTheDocument()
})

test('a long customer name is cut short, never the card made wider: the column is a share of the card, and the whole name is on hover', () => {
  const long = 'Test Customer With A Very Long Name That Would Not Fit Beside The Item'
  const { container } = render(<ToBuildCard rows={[line({ customerName: long })]} today={TODAY} />)
  // no track is sized by the name: the item and the customer are shares that may shrink to nothing, the day its own width
  expect(container.querySelector<HTMLElement>('[data-list-grid]')!.style.gridTemplateColumns).toBe('minmax(0,2fr) minmax(0,1fr) max-content')
  const cell = container.querySelector<HTMLElement>('[data-list-cell="customer"]')!
  expect(cell.className).toContain('truncate')
  expect(cell.className).toContain('min-w-0')
  expect(within(cell).getByTitle(long)).toHaveTextContent(long)
})
