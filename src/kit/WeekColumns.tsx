import { DayCover, DayNumber, EntryLine, WEEKDAY_LABELS, type CalendarEntries, type DaySelection } from './calendarParts'
import { daysBetween, addDays, formatLongDay, type Day } from './days'

/**
 * A week as seven day columns, Monday first: each day's name and number (today in green), then every line it
 * has, in the order given (time, then title, the title running on when long). A press on a day's empty part
 * selects it (`onSelectDay(day, 'day')`); a line's own press is its `onSelect` alone.
 */
export default function WeekColumns({
  weekStart,
  today,
  items,
  onSelectDay,
}: {
  weekStart: Day
  today: Day
  items: CalendarEntries
  onSelectDay?: (day: Day, why: DaySelection) => void
}) {
  const days = daysBetween(weekStart, addDays(weekStart, 6))
  return (
    <div className="grid grid-cols-7 overflow-hidden rounded-2xl border border-gray-200 bg-white">
      {days.map((day, i) => (
        <div
          key={day}
          role="group"
          aria-label={formatLongDay(day)}
          aria-current={day === today ? 'date' : undefined}
          className={`relative flex min-h-[480px] min-w-0 flex-col gap-2 px-1.5 pt-3 pb-4 ${i > 0 ? 'border-l border-gray-100' : ''}`}
        >
          {onSelectDay && <DayCover day={day} onSelect={() => onSelectDay(day, 'day')} />}
          <div aria-hidden="true" className="pointer-events-none relative flex items-center gap-1.5 px-1.5">
            <span className="text-[12px] font-medium tracking-[0.02em] text-squarage-black/45">{WEEKDAY_LABELS[i]}</span>
            <DayNumber day={day} today={today} />
          </div>
          <ul className="pointer-events-none relative flex min-w-0 flex-col gap-0.5">
            {(items[day] ?? []).map((entry) => (
              <li key={entry.key} className="min-w-0">
                <EntryLine entry={entry} wrap />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}
