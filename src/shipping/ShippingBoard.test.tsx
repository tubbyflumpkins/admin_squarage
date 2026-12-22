import { render, screen, within } from '@testing-library/react'
import ShippingBoard from './ShippingBoard'
import type { ShippingBoard as Board } from './shipQueries'

// The three lists from invented rows

const board: Board = {
  waiting: [
    { unconfirmed: false, orderId: 'o1', number: 41, customerName: 'Pat Invented', delivery: 'shipping', service: 'UPS Ground', place: 'Austin, TX', paidDay: '2026-12-10' },
    { unconfirmed: false, orderId: 'o2', number: 44, customerName: 'Sam Invented', delivery: 'local_delivery', service: 'Local delivery', place: 'Los Angeles, CA', paidDay: '2026-12-16' },
  ],
  onTheirWay: [
    { status: 'in_transit', cancelled: false, orderId: 'o3', number: 39, customerName: 'Lee Invented', shipmentId: 's3', carrier: 'UPS', service: 'Ground', trackingNumber: '1ZTRACK', trackingUrl: 'https://carrier.test/1ZTRACK', labelUrl: 'https://shippo.test/l.pdf', shippedDay: '2026-12-14' },
    { status: 'shipped', cancelled: false, orderId: 'o4', number: 40, customerName: 'Kim Invented', shipmentId: 's4', carrier: 'Freight Co', service: null, trackingNumber: 'F9', trackingUrl: null, labelUrl: null, shippedDay: '2026-12-15' },
  ],
  delivered: [{ orderId: 'o5', number: 35, customerName: 'Ray Invented', shipmentId: 's5', carrier: 'USPS', service: 'Priority Mail', deliveredDay: '2026-12-12' }],
}

test('waiting: each order opens, with its delivery kind, the service paid for, the city and state, and the days it has waited', () => {
  render(<ShippingBoard board={board} today="2026-12-16" />)
  const waiting = screen.getByRole('region', { name: 'Waiting to ship' })
  const first = within(waiting).getByRole('link', { name: 'Order #0041' }).closest('[role="row"]') as HTMLElement
  expect(within(waiting).getByRole('link', { name: 'Order #0041' })).toHaveAttribute('href', '/orders/o1')
  expect(within(first).getByText('Pat Invented')).toBeInTheDocument()
  expect(within(first).getByText('UPS Ground')).toBeInTheDocument()
  expect(within(first).getByText('Austin, TX')).toBeInTheDocument()
  expect(within(first).getByText('Waiting 6 days')).toBeInTheDocument()
  expect(within(waiting).getByText('Local delivery')).toBeInTheDocument()
  expect(within(waiting).queryByText(/Local delivery, Local delivery/)).toBeNull()
  expect(within(waiting).getByText('Paid today')).toBeInTheDocument()
  // oldest first is the read's order, kept
  const numbers = within(waiting).getAllByRole('link', { name: /^Order / }).map((link) => link.textContent)
  expect(numbers[0]).toContain('41')
})

test('on their way: the carrier, a tracking link, when it shipped and Print label; a shipment by hand without an address has its number as text', () => {
  render(<ShippingBoard board={board} today="2026-12-16" />)
  const way = screen.getByRole('region', { name: 'On their way' })
  expect(within(way).getByRole('link', { name: /1ZTRACK/ })).toHaveAttribute('href', 'https://carrier.test/1ZTRACK')
  expect(within(way).getByRole('link', { name: /Print label/ })).toHaveAttribute('href', 'https://shippo.test/l.pdf')
  expect(within(way).getAllByRole('link', { name: /Print label/ })).toHaveLength(1)
  expect(within(way).getByText('F9')).toBeInTheDocument()
  expect(within(way).queryByRole('link', { name: /F9/ })).toBeNull()
  expect(within(way).getByText('Freight Co')).toBeInTheDocument()
  expect(within(way).getByText('Shipped Dec 14')).toBeInTheDocument()
})

test('on their way: a shipment saved with fewer labels than boxes says so in its row (review 2, I2)', () => {
  const short = JSON.stringify({ labels: ['https://shippo.test/1.pdf'], transactions: ['tx1'], boxes: 2 })
  render(<ShippingBoard board={{ ...board, onTheirWay: [{ ...board.onTheirWay[0], labelUrl: short }, board.onTheirWay[1]] }} today="2026-12-16" />)
  const way = screen.getByRole('region', { name: 'On their way' })
  expect(within(way).getByText('1 of 2 labels read')).toBeInTheDocument()
  expect(within(way).getByRole('link', { name: /Print label/ })).toHaveAttribute('href', 'https://shippo.test/1.pdf')
})

test('on their way: one whose other label failed at Shippo says how many were made, not "read" (re-review R5)', () => {
  const failed = JSON.stringify({ labels: ['https://shippo.test/1.pdf'], transactions: ['tx1'], boxes: 2, failed: 1 })
  render(<ShippingBoard board={{ ...board, onTheirWay: [{ ...board.onTheirWay[0], labelUrl: failed }, board.onTheirWay[1]] }} today="2026-12-16" />)
  expect(within(screen.getByRole('region', { name: 'On their way' })).getByText('1 of 2 labels made')).toBeInTheDocument()
})

test('delivered lately lists what arrived', () => {
  render(<ShippingBoard board={board} today="2026-12-16" />)
  const done = screen.getByRole('region', { name: 'Delivered lately' })
  expect(within(done).getByText('Ray Invented')).toBeInTheDocument()
  expect(within(done).getByText('USPS Priority Mail')).toBeInTheDocument()
  expect(within(done).getByText('Delivered Dec 12')).toBeInTheDocument()
})

test('a list with nothing in it says so in words', () => {
  render(<ShippingBoard board={{ waiting: [], onTheirWay: [], delivered: [] }} today="2026-12-16" />)
  expect(screen.getByText('Nothing is waiting to ship.')).toBeInTheDocument()
  expect(screen.getByText('Nothing is on its way.')).toBeInTheDocument()
  expect(screen.getByText('Nothing delivered in the last 30 days.')).toBeInTheDocument()
})

test('a first label of a shipment with several is the one the page opens', () => {
  const several = { ...board, onTheirWay: [{ ...board.onTheirWay[0], labelUrl: JSON.stringify({ labels: ['https://shippo.test/1.pdf', 'https://shippo.test/2.pdf'], transactions: ['a', 'b'] }) }] }
  render(<ShippingBoard board={several} today="2026-12-16" />)
  expect(screen.getByRole('link', { name: /Print label/ })).toHaveAttribute('href', 'https://shippo.test/1.pdf')
})

test('an order with an unconfirmed purchase says so on its row; a cancelled order with a live label stays on their way saying Cancelled; a returned or failed parcel says its word', () => {
  const rows: Board = {
    waiting: [{ ...board.waiting[0], unconfirmed: true }],
    onTheirWay: [
      { ...board.onTheirWay[0], cancelled: true },
      { ...board.onTheirWay[1], status: 'returned' },
      { ...board.onTheirWay[1], shipmentId: 's9', orderId: 'o9', number: 49, status: 'failure' },
    ],
    delivered: [],
  }
  render(<ShippingBoard board={rows} today="2026-12-16" />)
  expect(within(screen.getByRole('region', { name: 'Waiting to ship' })).getByText('Label not confirmed')).toBeInTheDocument()
  const way = within(screen.getByRole('region', { name: 'On their way' }))
  expect(way.getByText('Cancelled')).toBeInTheDocument()
  expect(way.getByText('Returned')).toBeInTheDocument()
  expect(way.getByText('Delivery failed')).toBeInTheDocument()
})

test('a day inside a phrase is lower case: Delivered today, Shipped today', () => {
  render(<ShippingBoard board={{ ...board, onTheirWay: [{ ...board.onTheirWay[0], shippedDay: '2026-12-16' }], delivered: [{ ...board.delivered[0], deliveredDay: '2026-12-16' }] }} today="2026-12-16" />)
  expect(screen.getByText('Shipped today')).toBeInTheDocument()
  expect(screen.getByText('Delivered today')).toBeInTheDocument()
})
