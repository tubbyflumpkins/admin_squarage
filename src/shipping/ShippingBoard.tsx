import { formatDay, todayInStudio, type Day } from '@/kit/days'
import List from '@/kit/List'
import SectionLabel from '@/kit/SectionLabel'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { DELIVERY_LABELS, orderNumber } from '@/orders/order'
import { LOCAL_DELIVERY_LABEL, STATUS_WORDS, decodeLabels, labelsShort, waitedDays, waitedWords } from './labels'
import type { DeliveredRow, OnTheirWayRow, ShippingBoard as Board, WaitingRow } from './shipQueries'

const number = (row: { number: number }) => (
  <Text as="span" tone="muted" numeric>
    <span className="sr-only">Order</span> {orderNumber(row.number)}
  </Text>
)
const quiet = (words: string | null) => (
  <Text as="span" size="sm" tone="muted" breakAnywhere>
    {words ?? ''}
  </Text>
)
/** A name with its quiet details beneath, so a row reads on a phone: the details wrap, and nothing sets a width of its own. */
const stacked = (name: string, details: (string | null)[]) => (
  <span className="flex min-w-0 flex-col">
    <span className="min-w-0 truncate">{name}</span>
    <span className="flex flex-wrap gap-x-3">
      {details.filter((one): one is string => one !== null && one !== '').map((one) => (
        <Text as="span" size="sm" tone="muted" breakAnywhere key={one}>
          {one}
        </Text>
      ))}
    </span>
  </span>
)
/** A day inside a phrase: "Delivered today", not "Delivered Today". */
const inPhrase = (day: string) => (/^(Today|Tomorrow|Yesterday)$/.test(day) ? day.toLowerCase() : day)
/** How an order goes, once: the service when there is a carrier's, else the kind. */
const goes = (delivery: WaitingRow['delivery'], service: string | null) => (delivery === 'local_delivery' ? LOCAL_DELIVERY_LABEL : (service ?? DELIVERY_LABELS[delivery]))
const service = (row: { carrier: string | null; service: string | null }) => [row.carrier, row.service].filter(Boolean).join(' ') || 'By hand'
/** Fewer labels on record than boxes, said in the row: its order's card reads the rest. */
const fewerLabels = (labelUrl: string | null): string | null => {
  const short = labelsShort(decodeLabels(labelUrl, null))
  return short === null ? null : `${short.read} of ${short.boxes} labels ${short.missing === 0 ? 'made' : 'read'}`
}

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
            {
              key: 'customer',
              width: '1fr',
              render: (row) => stacked(row.customerName, [goes(row.delivery, row.service), row.place, row.unconfirmed ? 'Label not confirmed' : null]),
            },
            { key: 'waited', align: 'right', render: (row) => quiet(waitedWords(waitedDays(row.paidDay, today))) },
          ]}
          rows={board.waiting}
          roomy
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
            { key: 'customer', width: '1.4fr', render: (row) => stacked(row.customerName, [service(row), ['returned', 'failure'].includes(row.status) ? STATUS_WORDS[row.status as 'returned' | 'failure'] : null, row.cancelled ? 'Cancelled' : null, fewerLabels(row.labelUrl)]) },
            {
              key: 'tracking',
              width: '1fr',
              align: 'right',
              wrap: true,
              render: (row) => (
                <span className="flex min-w-0 flex-col items-end">
                  {row.trackingNumber === null ? (
                    quiet('No tracking')
                  ) : row.trackingUrl ? (
                    <Text as="span" size="sm" breakAnywhere>
                      <TextLink href={row.trackingUrl} external tone="default">
                        {row.trackingNumber}
                      </TextLink>
                    </Text>
                  ) : (
                    quiet(row.trackingNumber)
                  )}
                  {quiet(row.shippedDay ? `Shipped ${inPhrase(formatDay(row.shippedDay, today))}` : null)}
                </span>
              ),
            },
          ]}
          trailing={(row) => (row.labelUrl ? <PrintLabel labelUrl={row.labelUrl} /> : null)}
          rows={board.onTheirWay}
          roomy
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
            { key: 'customer', width: '1fr', render: (row) => stacked(row.customerName, [service(row)]) },
            { key: 'delivered', align: 'right', render: (row) => quiet(row.deliveredDay ? `Delivered ${inPhrase(formatDay(row.deliveredDay, today))}` : null) },
          ]}
          rows={board.delivered}
          roomy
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
