import Card from '@/kit/Card'
import { formatMonth, type Day } from '@/kit/days'
import { formatMoney } from '@/kit/money'
import Stat from '@/kit/Stat'

/**
 * This month's revenue (the lines of orders paid this month and not cancelled), with how many orders, as a card
 * whose title opens Numbers. Read only. No hooks, so the page renders it with what it worked out
 * (`monthSales`), and only for someone who can see orders.
 */
export default function SalesMonthCard({ revenueCents, orders, today }: { revenueCents: number; orders: number; today: Day }) {
  return (
    <Card title="Sales this month" href="/orders/numbers">
      <Stat label={formatMonth(today)} value={formatMoney(revenueCents)} note={orders === 1 ? '1 order' : `${orders} orders`} />
    </Card>
  )
}
