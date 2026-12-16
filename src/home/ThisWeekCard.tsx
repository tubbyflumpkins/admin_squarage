import type { CalendarItem } from '@/calendar/occurrences'
import { calendarHref } from '@/calendar/range'
import Card from '@/kit/Card'
import { formatDay, formatTime, type Day } from '@/kit/days'
import List from '@/kit/List'
import Text from '@/kit/Text'

/** Each day's items as a List group, in the order they came (by day, then the calendar's order within it). */
function byDay(items: CalendarItem[], today: Day) {
  const groups: { key: Day; label: string; rows: CalendarItem[] }[] = []
  for (const item of items) {
    const last = groups[groups.length - 1]
    if (last?.key === item.day) last.rows.push(item)
    else groups.push({ key: item.day, label: formatDay(item.day, today), rows: [item] })
  }
  return groups
}

/**
 * The rest of this week, today to Sunday, as a card: events and the tasks due, by day, each opening its week on
 * the calendar (an event opens itself there). A day with nothing is not listed. No hooks, so the page renders it
 * with what it read (`listCalendarItems(today, endOfWeek(today), viewer)`).
 */
export default function ThisWeekCard({ items, today }: { items: CalendarItem[]; today: Day }) {
  return (
    <Card title="This week" href="/calendar">
      <List
        columns={[
          {
            key: 'title',
            // A task due is quiet, as on the calendar
            render: (item) => (item.kind === 'task' ? <Text as="span" size="sm" tone="muted">{item.title}</Text> : item.title),
          },
          {
            key: 'time',
            align: 'right',
            render: (item) =>
              item.kind === 'event' && item.time && <Text as="span" size="sm" tone="muted">{formatTime(item.time)}</Text>,
          },
        ]}
        groups={byDay(items, today)}
        rowKey={(item) => `${item.kind}:${item.id}:${item.day}`}
        rowHref={(item) =>
          item.kind === 'event' ? `${calendarHref('week', item.day)}&event=${encodeURIComponent(item.id)}` : calendarHref('week', item.day)
        }
        dense
        empty={{ title: 'Nothing on the calendar this week.' }}
      />
    </Card>
  )
}
