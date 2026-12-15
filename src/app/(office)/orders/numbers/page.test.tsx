import { render, screen } from '@testing-library/react'
import { isValidElement, type ReactNode } from 'react'
import { requireSection } from '@/auth/access'
import { expenseYears, listSpend } from '@/expenses/queries'
import NumbersView from '@/orders/NumbersView'
import { listPaidLines, orderYears } from '@/orders/queries'
import OrderNumbersPage from './page'

// The Numbers page as a function: who it is for, which year it reads. Nothing is drawn; the tree is looked through.
vi.mock('@/db', () => ({ db: null }))
vi.mock('@/auth/access', () => ({ requireSection: vi.fn(async () => ({ id: 'u1', role: 'admin' })) }))
vi.mock('@/kit/days', async (actual) => ({ ...(await actual<typeof import('@/kit/days')>()), todayInStudio: () => '2026-12-10' }))
vi.mock('@/expenses/queries', () => ({ expenseYears: vi.fn(async () => [2025, 2024]), listSpend: vi.fn(async () => [{ day: '2025-03-04', cents: 1200 }]) }))
vi.mock('@/orders/queries', () => ({
  orderYears: vi.fn(async () => [2025]),
  listPaidLines: vi.fn(async () => [{ paidDay: '2025-03-01', collection: 'Warped', channel: 'Website', cents: 37500, orderId: 'o1' }]),
}))

function elementsIn(node: ReactNode): { type: unknown; props: Record<string, unknown> }[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}
const view = async (year?: string | string[]) => {
  const page = await OrderNumbersPage({ searchParams: Promise.resolve(year === undefined ? {} : { year }) })
  return elementsIn(page).find((element) => element.type === NumbersView)!.props
}

beforeEach(() => vi.mocked(listSpend).mockClear())

test('it is for whoever can see orders, and reads both lists of years, the paid lines and the year’s spend', async () => {
  const props = await view('2025')
  expect(requireSection).toHaveBeenCalledWith('orders')
  expect(orderYears).toHaveBeenCalled()
  expect(expenseYears).toHaveBeenCalled()
  expect(listPaidLines).toHaveBeenCalled()
  expect(listSpend).toHaveBeenCalledExactlyOnceWith(2025)
  expect(props.year).toBe(2025)
  expect(props.years).toEqual([2026, 2025, 2024])
  expect(props.numbers).toMatchObject({ revenueCents: 37500, expenseCents: 1200, orders: 1 })
})

test.each([undefined, '2023', 'all', '2025abc', ['2025', '2024']])('a year asked for as %j that is not in the list is the newest', async (asked) => {
  expect((await view(asked)).year).toBe(2026)
  expect(listSpend).toHaveBeenCalledExactlyOnceWith(2026)
})

test('a year whose every paid order was refunded in full is offered, and reads $0: revenue, orders and the average', async () => {
  // listPaidLines gives no line for an order refunded in full (countedLines); orderYears still names its year
  vi.mocked(orderYears).mockResolvedValueOnce([2023])
  vi.mocked(listPaidLines).mockResolvedValueOnce([])
  const props = await view('2023')
  expect(props.year).toBe(2023)
  expect(props.years).toEqual([2026, 2025, 2024, 2023])
  render(<NumbersView {...(props as Parameters<typeof NumbersView>[0])} />)
  expect(screen.getByRole('link', { name: '2023' })).toHaveAttribute('aria-current', 'page')
  // the Stat's label, its value beside it (the chart's legend says Revenue too)
  const stat = (label: string) => screen.getAllByText(label, { selector: 'span' }).find((el) => el.nextElementSibling)!.nextElementSibling as HTMLElement
  expect(stat('Revenue').textContent).toBe('$0')
  expect(stat('Orders').textContent).toBe('0')
  expect(stat('Average order').textContent).toBe('$0')
  expect(document.body.textContent).not.toMatch(/NaN|Infinity/)
})
