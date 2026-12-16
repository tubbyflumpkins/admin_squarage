import Card from '@/kit/Card'
import { formatDay, type Day } from '@/kit/days'
import List from '@/kit/List'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import { itemLabel } from '@/orders/order'
import type { ScheduleRow } from '@/orders/queries'
import { isOverdue } from '@/orders/rules'

/**
 * The next lines to build, as a card: the item, whose it is and when it is due (in the overdue colour once
 * that day is past; a Refunded pill when Stripe refunded its order in full), each opening its order; the title opens the Schedule. Read only. No hooks, so the page
 * renders it with what it read (`listToBuild`), and only for someone who can see orders.
 */
export default function ToBuildCard({ rows, today }: { rows: readonly ScheduleRow[]; today: Day }) {
  return (
    <Card title="To build" href="/orders/schedule">
      <List
        columns={[
          {
            key: 'item',
            render: (row) => (
              <span className="flex items-center gap-2">
                <span className="truncate">{itemLabel(row)}</span>
                {row.refunded && <Pill>Refunded</Pill>}
              </span>
            ),
          },
          { key: 'customer', render: (row) => <Text as="span" size="sm" tone="muted">{row.customerName}</Text> },
          {
            key: 'due',
            align: 'right',
            render: (row) => (
              <Text as="span" size="sm" tone={isOverdue(row, today) ? 'danger' : 'muted'}>
                {formatDay(row.dueDay, today)}
              </Text>
            ),
          },
        ]}
        rows={rows}
        rowKey={(row) => row.itemId}
        rowHref={(row) => `/orders/${row.orderId}`}
        dense
        empty={{ title: 'Nothing to build.' }}
      />
    </Card>
  )
}
