import Tabs from '@/kit/Tabs'

const EXPENSE_TABS = [
  { label: 'List', href: '/expenses' },
  { label: 'Where the money goes', href: '/expenses/breakdown' },
]

/** The Expenses page's two views: the list, and where the money goes. */
export default function ExpenseTabs({ current }: { current: '/expenses' | '/expenses/breakdown' }) {
  return <Tabs label="Expenses views" tabs={EXPENSE_TABS} current={current} />
}
