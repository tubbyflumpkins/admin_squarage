import { formatDay, todayInStudio, type Day } from '@/kit/days'
import List from '@/kit/List'
import SectionLabel from '@/kit/SectionLabel'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { DELIVERY_LABELS } from '@/orders/order'
import { waitedDays, waitedWords } from './labels'
import type { DeliveredRow, OnTheirWayRow, ShippingBoard as Board, WaitingRow } from './shipQueries'

const number = (row: { number: number }) => (
  <Text as="span" tone="muted" numeric>
    <span className="sr-only">Order</span> {row.number}
  </Text>
)
const quiet = (words: string | null) => (
  <Text as="span" size="sm" tone="muted">
    {words ?? ''}
  </Text>
)
const service = (row: { carrier: string | null; service: string | null }) => [row.carrier, row.service].filter(Boolean).join(' ') || 'By hand'

/**
 * The Shipping page's three lists: what is waiting to ship (oldest first), what is on its way, and what was delivered lately. Each row opens
 * its order. No hooks: a server page renders it. Empty lists say so in words.
 */
export default function ShippingBoard({ board, today = todayInStudio() }: { board: Board; today?: Day }) {
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3" aria-label="Waiting to ship">
        <SectionLabel>Waiting to ship</SectionLabel>
        <List<WaitingRow>
          columns={[
            { key: 'number', width: 'max-content', render: number },
            { key: 'customer', width: '1fr', render: (row) => row.customerName },
            { key: 'service', render: (row) => quiet(row.service ? `${DELIVERY_LABELS[row.delivery]}, ${row.service}` : DELIVERY_LABELS[row.delivery]) },
            { key: 'place', render: (row) => quiet(row.place) },
            { key: 'waited', align: 'right', render: (row) => quiet(waitedWords(waitedDays(row.paidDay, today))) },
          ]}
          rows={board.waiting}
          rowKey={(row) => row.orderId}
          rowHref={(row) => `/orders/${row.orderId}`}
          empty={{ title: 'Nothing is waiting to ship.', hint: 'A paid order that ships or is delivered shows here until it goes out.' }}
        />
      </section>
      <section className="flex flex-col gap-3" aria-label="On their way">
        <SectionLabel>On their way</SectionLabel>
        <List<OnTheirWayRow>
          columns={[
            { key: 'number', width: 'max-content', render: number },
            { key: 'customer', width: '1fr', render: (row) => row.customerName },
            { key: 'carrier', render: (row) => quiet(service(row)) },
            {
              key: 'tracking',
              render: (row) =>
                row.trackingNumber === null ? quiet('No tracking') : row.trackingUrl ? (
                  <Text as="span" size="sm">
                    <TextLink href={row.trackingUrl} external tone="default">
                      {row.trackingNumber}
                    </TextLink>
                  </Text>
                ) : (
                  quiet(row.trackingNumber)
                ),
            },
            { key: 'shipped', align: 'right', render: (row) => quiet(row.shippedDay ? `Shipped ${formatDay(row.shippedDay, today)}` : null) },
          ]}
          trailing={(row) => (row.labelUrl ? <PrintLabel labelUrl={row.labelUrl} /> : null)}
          rows={board.onTheirWay}
          rowKey={(row) => row.shipmentId}
          rowHref={(row) => `/orders/${row.orderId}`}
          empty={{ title: 'Nothing is on its way.', hint: 'A shipment shows here from the day its label is bought until it is delivered.' }}
        />
      </section>
      <section className="flex flex-col gap-3" aria-label="Delivered lately">
        <SectionLabel>Delivered lately</SectionLabel>
        <List<DeliveredRow>
          columns={[
            { key: 'number', width: 'max-content', render: number },
            { key: 'customer', width: '1fr', render: (row) => row.customerName },
            { key: 'carrier', render: (row) => quiet(service(row)) },
            { key: 'delivered', align: 'right', render: (row) => quiet(row.deliveredDay ? `Delivered ${formatDay(row.deliveredDay, today)}` : null) },
          ]}
          rows={board.delivered}
          rowKey={(row) => row.shipmentId}
          rowHref={(row) => `/orders/${row.orderId}`}
          empty={{ title: 'Nothing delivered in the last 30 days.' }}
        />
      </section>
    </div>
  )
}

/** The first label of a shipment, opened in a new tab (a shipment of several boxes has the rest on its order). */
function PrintLabel({ labelUrl }: { labelUrl: string }) {
  const first = labelUrl.startsWith('{') ? firstOf(labelUrl) : labelUrl
  if (first === null) return null
  return (
    <Text as="span" size="sm">
      <TextLink href={first} external tone="default">
        Print label
      </TextLink>
    </Text>
  )
}

function firstOf(stored: string): string | null {
  try {
    const found = JSON.parse(stored) as { labels?: unknown }
    return Array.isArray(found.labels) && typeof found.labels[0] === 'string' ? found.labels[0] : null
  } catch {
    return null
  }
}
