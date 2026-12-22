import { isValidElement, type ReactNode } from 'react'
import { requireSection } from '@/auth/access'
import Tabs from '@/kit/Tabs'
import OrderList from '@/orders/OrderList'
import { listOrders } from '@/orders/queries'
import CustomLinksCard from '@/payments/CustomLinksCard'
import { listCustomLinks } from '@/payments/linkQueries'
import OrdersPage from './page'

// The Orders page as a function: who it is for, what it reads, and that a failed read of labs' links leaves the
// orders standing. Nothing is drawn; the tree is looked through.
vi.mock('@/db', () => ({ db: null }))
vi.mock('@/auth/access', () => ({ requireSection: vi.fn(async () => ({ id: 'u1', role: 'admin' })) }))
vi.mock('@/kit/days', async (actual) => ({ ...(await actual<typeof import('@/kit/days')>()), todayInStudio: () => '2026-12-10' }))
vi.mock('@/orders/queries', () => ({ listOrders: vi.fn(async () => []) }))
vi.mock('@/payments/linkQueries', () => ({ listCustomLinks: vi.fn(async () => []) }))

function elementsIn(node: ReactNode): { type: unknown; props: Record<string, unknown> }[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}
const propsOf = (tree: ReactNode, type: unknown) => elementsIn(tree).find((element) => element.type === type)?.props

const page = (tab?: string | string[]) => OrdersPage({ searchParams: Promise.resolve(tab === undefined ? {} : { tab }) })

test('it is for whoever can see orders, and shows the orders and labs\' links', async () => {
  const tree = await page()
  expect(requireSection).toHaveBeenCalledWith('orders')
  expect(listOrders).toHaveBeenCalled()
  expect(propsOf(tree, OrderList)?.rows).toEqual([])
  expect(propsOf(tree, CustomLinksCard)?.links).toEqual([])
})

test('the tab is read from the address: one of the three, and anything else is Open (the old Unpaid tab too); Open says how many it holds', async () => {
  const row = (over: object) => ({ cancelled: false, step: 'placed', money: 'paid', ...over })
  // open: one placed, one not paid, one delivered and not paid. Done: one delivered and paid
  vi.mocked(listOrders).mockResolvedValue([row({}), row({ money: 'unpaid' }), row({ step: 'delivered' }), row({ step: 'delivered', money: 'unpaid' }), row({ cancelled: true })] as never)
  for (const [asked, tab] of [[undefined, 'open'], ['unpaid', 'open'], ['done', 'done'], ['cancelled', 'cancelled'], ['paid', 'open'], [['done', 'cancelled'], 'open'], ['<b>', 'open']] as const) {
    const tree = await page(asked as string | string[] | undefined)
    expect([asked, propsOf(tree, OrderList)?.tab]).toEqual([asked, tab])
    const tabs = propsOf(tree, Tabs)
    expect(tabs?.current).toBe(tab === 'open' ? '/orders' : `/orders?tab=${tab}`)
    expect(tabs?.tabs).toEqual([
      { label: 'Open', href: '/orders', count: 3 },
      { label: 'Done', href: '/orders?tab=done' },
      { label: 'Cancelled', href: '/orders?tab=cancelled' },
    ])
  }
  vi.mocked(listOrders).mockResolvedValue([])
})

test('labs\' links that cannot be read (labs changed its table, say) leave the orders standing: the card gets none', async () => {
  vi.mocked(listCustomLinks).mockRejectedValueOnce(new Error('The customer links could not be read.'))
  const tree = await page()
  expect(propsOf(tree, OrderList)?.rows).toEqual([])
  expect(propsOf(tree, CustomLinksCard)?.links).toBeNull()
})
