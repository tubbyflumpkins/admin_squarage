import { isValidElement, type ReactNode } from 'react'
import { requireSection } from '@/auth/access'
import type { SessionUser } from '@/auth/roles'
import ToBuildCard from '@/home/ToBuildCard'
import { listToBuild, type ScheduleRow } from '@/orders/queries'
import HomePage from './page'

// Home's page as a function: who it reads orders for. Nothing is drawn; the tree it hands back is looked through.
vi.mock('@/db', () => ({ db: null }))
vi.mock('@/auth/access', async () => ({
  requireSection: vi.fn(),
  // the real rule for who sees what: the page's own question
  canSee: (await vi.importActual<typeof import('@/auth/sections')>('@/auth/sections')).canSee,
}))
vi.mock('@/calendar/queries', () => ({ listCalendarItems: vi.fn(async () => []) }))
vi.mock('@/links/queries', () => ({ listQuickLinks: vi.fn(async () => []) }))
vi.mock('@/notes/queries', () => ({ listNotes: vi.fn(async () => []) }))
vi.mock('@/projects/queries', () => ({ listProjectNames: vi.fn(async () => []) }))
vi.mock('@/tasks/queries', () => ({ listOpenTasks: vi.fn(async () => []), listPeople: vi.fn(async () => []) }))
vi.mock('@/orders/queries', () => ({ listToBuild: vi.fn() }))

const someone = (role: SessionUser['role']) => ({ id: 'u1', role }) as SessionUser
const home = () => HomePage({ searchParams: Promise.resolve({}) })

/** Every element in a tree a page handed back, without drawing it. */
function elementsIn(node: ReactNode): { type: unknown; props: Record<string, unknown> }[] {
  if (Array.isArray(node)) return node.flatMap(elementsIn)
  if (!isValidElement<Record<string, unknown>>(node)) return []
  return [node, ...elementsIn(node.props.children as ReactNode)]
}
const toBuildCards = (page: ReactNode) => elementsIn(page).filter((element) => element.type === ToBuildCard)

const ROW: ScheduleRow = {
  itemId: 'i1', orderId: 'o1', orderNumber: 23, customerName: 'A customer', title: 'Mateo chair', quantity: 4, fromStock: false, state: 'to_build',
  paidDay: '2026-12-05', dueDay: '2027-01-04',
}

beforeEach(() => vi.mocked(listToBuild).mockReset())

test("a creator's Home reads no order: listToBuild is never called, and there is no To build card", async () => {
  vi.mocked(requireSection).mockResolvedValue(someone('creator'))
  const page = await home()
  expect(requireSection).toHaveBeenCalledWith('home')
  expect(listToBuild).not.toHaveBeenCalled()
  expect(toBuildCards(page)).toEqual([])
})

test("an admin's Home reads the next five lines to build and hands them to the To build card", async () => {
  vi.mocked(requireSection).mockResolvedValue(someone('admin'))
  vi.mocked(listToBuild).mockResolvedValue([ROW])
  const page = await home()
  expect(listToBuild).toHaveBeenCalledExactlyOnceWith(5)
  expect(toBuildCards(page).map((card) => card.props.rows)).toEqual([[ROW]])
})
