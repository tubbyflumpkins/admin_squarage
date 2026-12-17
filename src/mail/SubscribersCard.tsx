import Button from '@/kit/Button'
import Card from '@/kit/Card'
import { formatDay, type Day } from '@/kit/days'
import List from '@/kit/List'
import Pager from '@/kit/Pager'
import Text from '@/kit/Text'
import { PAGE_SIZE, type SubscriberRow } from './queries'

/** The newsletter's list: how many are on it, and who, newest first. Read only. Export CSV holds what the table shows. */
export default function SubscribersCard({ rows, total, page, today, hrefFor }: { rows: SubscriberRow[]; total: number; page: number; today: Day; hrefFor: (page: number) => string }) {
  return (
    <Card
      title="Subscribers"
      action={
        <Button size="sm" href="/emails/subscribers.csv" download="subscribers.csv">
          Export CSV
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <Text>
          {total} {total === 1 ? 'person is' : 'people are'} on the newsletter list.
        </Text>
        <List
          columns={[
            { key: 'email', width: '1fr', render: (row) => row.email },
            { key: 'joined', width: 'max-content', render: (row) => <Text as="span" size="sm" tone="muted">{formatDay(row.joined as Day, today)}</Text> },
            { key: 'source', width: 'max-content', render: (row) => <Text as="span" size="sm" tone="muted">{row.source}</Text> },
          ]}
          rows={rows}
          rowKey={(row) => row.id}
          empty={{ title: 'Nobody has signed up yet.' }}
        />
        <Pager label="Subscriber pages" page={page} pages={Math.max(1, Math.ceil(total / PAGE_SIZE))} hrefFor={hrefFor} />
      </div>
    </Card>
  )
}
