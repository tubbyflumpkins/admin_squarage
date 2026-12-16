import Card from '@/kit/Card'
import { formatDay, formatTime, type Day } from '@/kit/days'
import List from '@/kit/List'
import Text from '@/kit/Text'

/**
 * A project's coming events, as a card: each once, with its next day and time, opening it on the calendar. No hooks, so a
 * server page renders it with what it read (`listUpcomingEvents({ projectId, from: today, limit })`).
 */
export default function ProjectEvents({ rows, today }: { rows: { id: string; title: string; day: Day; time: string | null }[]; today: Day }) {
  return (
    <Card title="Events" href="/calendar">
      <List
        columns={[
          { key: 'title', render: (row) => row.title },
          {
            key: 'when',
            align: 'right',
            render: (row) => (
              <Text as="span" size="sm" tone="muted">
                {formatDay(row.day, today)}
                {row.time ? `, ${formatTime(row.time)}` : ''}
              </Text>
            ),
          },
        ]}
        rows={rows}
        rowKey={(row) => row.id}
        rowHref={(row) => `/calendar?view=month&day=${row.day}&event=${encodeURIComponent(row.id)}`}
        dense
        empty={{ title: 'No events coming up.', hint: 'Give an event this project on the calendar.' }}
      />
    </Card>
  )
}
