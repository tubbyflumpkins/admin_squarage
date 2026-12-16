import { DayCover, DayNumber, EntryLine, WEEKDAY_LABELS, type CalendarEntries, type DaySelection } from './calendarParts'
import { compareDays, daysBetween, endOfMonth, endOfWeek, formatLongDay, startOfMonth, startOfWeek, type Day } from './days'
import { focusRing } from './pillClasses'

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** How many lines a day shows before "N more". */
export const MONTH_DAY_LINES = 4

/**
 * A month as whole weeks, Monday first (four to six rows): thin light lines, quiet day numbers, today in
 * green, the days outside the month quieter. Each day lists its lines (time, then title), four at most, then
 * "2 more", which selects the day (`onSelectDay(day, 'more')`). A press on a day's empty part selects it
 * (`onSelectDay(day, 'day')`); a line's own press is its `onSelect` alone.
 */
export default function MonthGrid({
  month,
  today,
  items,
  onSelectDay,
}: {
  month: Day
  today: Day
  items: CalendarEntries
  onSelectDay?: (day: Day, why: DaySelection) => void
}) {
  const first = startOfMonth(month)
  const last = endOfMonth(month)
  const days = daysBetween(startOfWeek(first), endOfWeek(last))
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7))
  return (
    <div className="overflow-hidden rounded-2xl border border-gray-200 bg-white">
      <div aria-hidden="true" className="grid grid-cols-7">
        {WEEKDAY_LABELS.map((label) => (
          <span key={label} className="px-3 pt-3 pb-2 text-[12px] font-medium tracking-[0.02em] text-squarage-black/45">
            {label}
          </span>
        ))}
      </div>
      {weeks.map((week) => (
        <div key={week[0]} className="grid grid-cols-7 border-t border-gray-100">
          {week.map((day, i) => {
            const outside = compareDays(day, first) < 0 || compareDays(day, last) > 0
            const lines = items[day] ?? []
            const shown = lines.slice(0, MONTH_DAY_LINES)
            const more = lines.length - shown.length
            const dayNumber = Number(day.slice(8, 10))
            return (
              <div
                key={day}
                role="group"
                aria-label={formatLongDay(day)}
                aria-current={day === today ? 'date' : undefined}
                className={`relative flex min-h-[128px] min-w-0 flex-col gap-1 p-1.5 ${i > 0 ? 'border-l border-gray-100' : ''}`}
              >
                {onSelectDay && <DayCover day={day} onSelect={() => onSelectDay(day, 'day')} />}
                <div aria-hidden="true" className="pointer-events-none relative px-0.5">
                  <DayNumber day={day} today={today} outside={outside} label={dayNumber === 1 ? `${MONTH_SHORT[Number(day.slice(5, 7)) - 1]} 1` : undefined} />
                </div>
                <ul className={`pointer-events-none relative flex min-w-0 flex-col ${outside ? 'opacity-60' : ''}`}>
                  {shown.map((entry) => (
                    <li key={entry.key} className="min-w-0">
                      <EntryLine entry={entry} />
                    </li>
                  ))}
                  {more > 0 && (
                    <li>
                      {onSelectDay ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            onSelectDay(day, 'more')
                          }}
                          className={`pointer-events-auto cursor-pointer rounded-md px-1.5 py-0.5 text-[12px] font-medium text-squarage-black/50 transition-colors hover:text-squarage-green ${focusRing}`}
                        >
                          {more} more
                        </button>
                      ) : (
                        <span className="px-1.5 text-[12px] font-medium text-squarage-black/50">{more} more</span>
                      )}
                    </li>
                  )}
                </ul>
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}
