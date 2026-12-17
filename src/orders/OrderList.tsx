import { formatDay, type Day } from '@/kit/days'
import List from '@/kit/List'
import { formatMoney } from '@/kit/money'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import type { OrderSummary } from './order'
import { STATUS_LABELS, STATUS_TONES, groupOrders, listDayOf } from './rules'

/**
 * Every order, grouped Unpaid, To make, Delivered, Cancelled (an empty group is not drawn): its number, the
 * customer, its lines in a few words, the total and the day that matters. Stripe's two states have no group: a
 * clearing order sits in Unpaid with a Payment clearing badge, a refunded one in its paid group with a Refunded
 * badge. A row opens the order. No hooks: a server page renders it.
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
          key: 'badge',
          render: (row) =>
            row.status === 'clearing' || row.status === 'refunded' ? (
              <Pill tone={STATUS_TONES[row.status]}>{STATUS_LABELS[row.status]}</Pill>
            ) : row.shipState != null && row.status !== 'cancelled' && row.status !== 'unpaid' ? (
              // What its shipments say, beside what the building says: a parcel on its way, or arrived
              <Pill tone={row.shipState === 'delivered' ? 'green' : 'blue'}>{row.shipState === 'delivered' ? 'Arrived' : 'Shipped'}</Pill>
            ) : null,
        },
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
