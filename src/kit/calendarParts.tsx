import { formatLongDay, type Day } from './days'
import { focusRing } from './pillClasses'

/** One line on a calendar day. `time` is already written for people ("2pm"); `quiet` draws it gray (a task due). */
export type CalendarEntry = { key: string; label: string; time?: string; quiet?: boolean; onSelect?(): void }

/** Each day's lines, in the order they show. */
export type CalendarEntries = Record<Day, CalendarEntry[]>

/** Why a day was selected: a press on the day itself, or on its "N more". */
export type DaySelection = 'day' | 'more'

export const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

/** A calendar day's number: quiet, in a green round when it is today, quieter still outside the month. Kit only. */
export function DayNumber({ day, today, outside = false, label }: { day: Day; today: Day; outside?: boolean; label?: string }) {
  const n = Number(day.slice(8, 10))
  if (day === today) {
    return <span className="inline-flex size-6 items-center justify-center rounded-full bg-squarage-green text-[12px] font-medium text-white tabular-nums">{n}</span>
  }
  return (
    <span className={`inline-flex h-6 items-center px-1 text-[12px] tabular-nums ${outside ? 'text-squarage-black/25' : 'text-squarage-black/55'}`}>
      {label ?? n}
    </span>
  )
}

/** The press that covers a day, under its lines, so an empty part of the day selects it. Kit only. */
export function DayCover({ day, onSelect }: { day: Day; onSelect: () => void }) {
  return (
    <button
      type="button"
      aria-label={`Select ${formatLongDay(day)}`}
      onClick={onSelect}
      className={`absolute inset-0 cursor-pointer transition-colors hover:bg-squarage-black/[0.025] ${focusRing} focus-visible:-outline-offset-2`}
    />
  )
}

/** One line: the time, quiet, then the title. A button when it can be selected. `wrap` lets a long title run on. Kit only. */
export function EntryLine({ entry, wrap = false }: { entry: CalendarEntry; wrap?: boolean }) {
  const content = (
    <>
      {/* the space keeps "2pm Fair" apart for a screen reader; a flex row draws no gap for it */}
      {entry.time && <span className="shrink-0 text-squarage-black/50 tabular-nums">{entry.time}</span>}
      {entry.time && ' '}
      <span className={wrap ? 'min-w-0 break-words' : 'min-w-0 truncate'}>{entry.label}</span>
    </>
  )
  const look = `pointer-events-auto flex w-full min-w-0 items-baseline gap-1.5 rounded-md px-1.5 py-0.5 text-left text-[13px] leading-5 ${
    entry.quiet ? 'text-squarage-black/50' : 'text-squarage-black'
  }`
  if (!entry.onSelect) return <span className={look}>{content}</span>
  const select = entry.onSelect
  return (
    <button
      type="button"
      onClick={(e) => {
        // the day's own press sits under the line: the line's press is the line's alone
        e.stopPropagation()
        select()
      }}
      className={`${look} cursor-pointer transition-colors hover:bg-squarage-black/5 hover:text-squarage-black ${focusRing}`}
    >
      {content}
    </button>
  )
}
