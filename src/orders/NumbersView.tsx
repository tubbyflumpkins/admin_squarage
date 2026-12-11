import BarChart from '@/kit/BarChart'
import Card from '@/kit/Card'
import { shortMonth } from '@/kit/days'
import List from '@/kit/List'
import { formatMoney } from '@/kit/money'
import Stat from '@/kit/Stat'
import Tabs from '@/kit/Tabs'
import Text from '@/kit/Text'
import type { Breakdown, Numbers } from './numbers'

const money = (cents: number) => formatMoney(cents)
const ordersCount = (n: number) => (n === 1 ? '1 order' : `${n} orders`)
const numbersHref = (year: number) => `/orders/numbers?year=${year}`

/** A quiet list of names, each with its orders and its revenue, largest first. */
function BreakdownList({ rows }: { rows: readonly Breakdown[] }) {
  return (
    <List
      columns={[
        { key: 'name', render: (row) => row.name },
        { key: 'orders', align: 'right', render: (row) => <Text as="span" size="sm" tone="muted" numeric>{ordersCount(row.orders)}</Text> },
        { key: 'revenue', align: 'right', render: (row) => <Text as="span" numeric>{money(row.cents)}</Text> },
      ]}
      rows={rows}
      rowKey={(row) => row.name}
      dense
      empty={{ title: 'No sales this year.' }}
    />
  )
}

/**
 * The Numbers tab: the year switch, four figures, revenue beside expenses by month, and where the revenue came
 * from. Read only. No hooks: the page renders it with what it read.
 */
export default function NumbersView({ year, years, numbers }: { year: number; years: readonly number[]; numbers: Numbers }) {
  return (
    <div className="flex flex-col gap-6">
      <Tabs label="Year" tabs={years.map((y) => ({ label: String(y), href: numbersHref(y) }))} current={numbersHref(year)} />
      <Card>
        <div className="grid grid-cols-4 gap-6">
          <Stat label="Revenue" value={money(numbers.revenueCents)} note="Items, before shipping and tax" />
          <Stat label="Expenses" value={money(numbers.expenseCents)} note="Money out" />
          <Stat label="Orders" value={String(numbers.orders)} />
          <Stat label="Average order" value={money(numbers.averageCents)} />
        </div>
      </Card>
      <Card title="By month">
        <BarChart
          label={`Revenue and expenses by month, ${year}`}
          series={[
            { name: 'Revenue', tone: 'green' },
            { name: 'Expenses', tone: 'neutral' },
          ]}
          groups={numbers.months.map((m) => ({ label: shortMonth(m.month), values: [m.revenueCents, m.expenseCents] }))}
          format={money}
        />
      </Card>
      <div className="grid grid-cols-2 items-start gap-6">
        <Card title="By collection">
          <BreakdownList rows={numbers.byCollection} />
        </Card>
        <Card title="By where it came from">
          <BreakdownList rows={numbers.byChannel} />
        </Card>
      </div>
    </div>
  )
}
