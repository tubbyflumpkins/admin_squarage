import { dayOfInstant, formatDay, type Day } from '@/kit/days'
import Card from '@/kit/Card'
import List from '@/kit/List'
import Pager from '@/kit/Pager'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { PAGE_SIZE, type SentRow } from './queries'
import SendButton from './SendButton'
import { actionOf, errorWords, KIND_WORDS, STATE_TONES, STATE_WORDS, stateOf } from './states'

/**
 * The log of the emails an order sent or waits to send, newest first. When, which email, the order, the status in
 * plain words, the error if any, the recipient, and the action: Send now (waiting, held) or Send again (failed).
 * Opening the page sends nothing. A server component: the action is a client button.
 */
export default function SentCard({ rows, total, page, today, hrefFor }: { rows: SentRow[]; total: number; page: number; today: Day; hrefFor: (page: number) => string }) {
  return (
    <Card title="Sent">
      <List
        columns={[
          {
            key: 'what',
            width: '1fr',
            render: (row) => (
              <div className="flex flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Text as="span">
                    {KIND_WORDS[row.kind] ?? row.kind} for{' '}
                    <TextLink href={`/orders/${row.orderId}`} tone="default">
                      order {row.orderNumber}
                    </TextLink>
                  </Text>
                  <Pill tone={STATE_TONES[stateOf(row)]}>{STATE_WORDS[stateOf(row)]}</Pill>
                </div>
                <Text as="span" size="sm" tone="muted">
                  {formatDay(dayOfInstant(row.sentAt ?? row.createdAt), today)} · {row.toEmail}
                </Text>
                {errorWords(row) !== null && (
                  <Text as="span" size="sm" tone="danger">
                    {errorWords(row)}
                  </Text>
                )}
              </div>
            ),
          },
        ]}
        rows={rows}
        rowKey={(row) => row.id}
        trailing={(row) => {
          const action = actionOf(stateOf(row))
          return action === null ? null : <SendButton id={row.id} label={action} />
        }}
        empty={{ title: 'Nothing sent yet.', hint: 'A paid order from the website queues its confirmation here.' }}
      />
      <Pager label="Sent pages" page={page} pages={Math.max(1, Math.ceil(total / PAGE_SIZE))} hrefFor={hrefFor} />
    </Card>
  )
}
