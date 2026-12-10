import { formatDay, type Day } from '@/kit/days'
import List from '@/kit/List'
import { formatMoney } from '@/kit/money'
import Text from '@/kit/Text'
import type { OrderSummary } from './order'
import { groupOrders, listDayOf } from './rules'

/**
 * Every order, grouped Unpaid, To make, Delivered, Cancelled (an empty group is not drawn): its number, the
 * customer, its lines in a few words, the total and the day that matters. A row opens the order. No hooks: a
 * server page renders it.
 */
export default function OrderList({ rows, today }: { rows: readonly OrderSummary[]; today: Day }) {
  return (
    <List
      columns={[
        {
          key: 'number',
          width: 'max-content',
          render: (row) => (
            <Text as="span" tone="muted" numeric>
              <span className="sr-only">Order</span> {row.number}
            </Text>
          ),
        },
        { key: 'customer', width: '1fr', render: (row) => row.customerName },
        {
          key: 'items',
          width: '2fr',
          render: (row) => <Text as="span" size="sm" tone="muted">{row.itemsLine || 'No items yet'}</Text>,
        },
        { key: 'total', align: 'right', render: (row) => <Text as="span" numeric>{formatMoney(row.totalCents, { cents: 'auto' })}</Text> },
        {
          key: 'day',
          align: 'right',
          render: (row) => (
            <Text as="span" size="sm" tone="muted">
              {formatDay(listDayOf(row), today)}
            </Text>
          ),
        },
      ]}
      groups={groupOrders(rows)}
      rowKey={(row) => row.id}
      rowHref={(row) => `/orders/${row.id}`}
      empty={{ title: 'No orders yet.', hint: 'Type one in with New order.' }}
    />
  )
}
