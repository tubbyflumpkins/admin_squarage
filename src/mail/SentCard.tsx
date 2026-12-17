import { dayOfInstant, formatDay, type Day } from '@/kit/days'
import Card from '@/kit/Card'
import List from '@/kit/List'
import Pager from '@/kit/Pager'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { orderNumber } from '@/orders/order'
import { PAGE_SIZE, type SentRow } from './queries'
import SendButton from './SendButton'
import { actionOf, errorWords, heldWords, KIND_WORDS, STATE_TONES, STATE_WORDS, stateOf } from './states'

/**
 * The log of the emails an order sent or waits to send, newest first. When, which email, the order, the status in
 * plain words, the error if any, the recipient, and the action: Send now (waiting, held) or Send again (failed).
 * Opening the page sends nothing. A server component: the action is a client button.
 */
export default function SentCard({ rows, total, page, today, now, hrefFor }: { rows: SentRow[]; total: number; page: number; today: Day; now: Date; hrefFor: (page: number) => string }) {
  return (
    <Card title="Sent">
      {/* One line a row (the list's rows are one line tall); on a narrow screen the list scrolls inside the card */}
      <div className="overflow-x-auto">
        <div className="min-w-[760px]">
          <List
            columns={[
              { key: 'order', width: 'max-content', render: (row) => <TextLink href={`/orders/${row.orderId}`} tone="default">Order {orderNumber(row.orderNumber)}</TextLink> },
              { key: 'kind', width: '1fr', render: (row) => KIND_WORDS[row.kind] ?? row.kind },
              { key: 'state', width: 'max-content', render: (row) => <Pill tone={STATE_TONES[stateOf(row, now)]}>{STATE_WORDS[stateOf(row, now)]}</Pill> },
              {
                key: 'to',
                width: '3fr',
                render: (row) => (
                  <>
                    <Text as="span" size="sm">{row.toEmail}</Text>
                    {heldWords(row) !== null && (
                      <Text as="span" size="sm" tone="muted">
                        {' '}
                        · {heldWords(row)}
                      </Text>
                    )}
                    {errorWords(row) !== null && (
                      <Text as="span" size="sm" tone="danger">
                        {' '}
                        · {errorWords(row)}
                      </Text>
                    )}
                  </>
                ),
              },
              { key: 'when', width: 'max-content', align: 'right', render: (row) => <Text as="span" size="sm" tone="muted">{formatDay(dayOfInstant(row.sentAt ?? row.createdAt), today)}</Text> },
            ]}
            rows={rows}
            rowKey={(row) => row.id}
            trailing={(row) => {
              const action = actionOf(stateOf(row, now))
              return action === null ? null : <SendButton id={row.id} label={action} />
            }}
            empty={{ title: 'Nothing sent yet.', hint: 'A paid order from the website queues its confirmation here. An email sent from an order shows here too.' }}
          />
        </div>
      </div>
      <Pager label="Sent pages" page={page} pages={Math.max(1, Math.ceil(total / PAGE_SIZE))} hrefFor={hrefFor} />
    </Card>
  )
}
