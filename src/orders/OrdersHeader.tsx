import Button from '@/kit/Button'
import PageHeader from '@/kit/PageHeader'
import Tabs from '@/kit/Tabs'
import NewOrderButton from './NewOrderButton'

const ORDER_TABS = [
  { label: 'Orders', href: '/orders' },
  { label: 'Schedule', href: '/orders/schedule' },
  { label: 'Numbers', href: '/orders/numbers' },
]

/** The top of the three Orders pages: the header with New order, and the tabs. No hooks: a server page renders it. */
export default function OrdersHeader({ current }: { current: '/orders' | '/orders/schedule' | '/orders/numbers' }) {
  return (
    <>
      <PageHeader
        title="Orders"
        actions={
          <>
            <Button href="/orders/shipping">Shipping</Button>
            <NewOrderButton />
          </>
        }
      />
      <div className="mb-6">
        <Tabs label="Orders, schedule or numbers" tabs={ORDER_TABS} current={current} />
      </div>
    </>
  )
}
