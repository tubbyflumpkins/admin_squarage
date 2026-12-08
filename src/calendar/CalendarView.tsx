'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'
import Button from '@/kit/Button'
import type { CalendarEntries } from '@/kit/calendarParts'
import { addDays, addMonths, compareDays, formatMonth, formatTime, formatWeek, startOfWeek, type Day } from '@/kit/days'
import IconButton from '@/kit/IconButton'
import MonthGrid from '@/kit/MonthGrid'
import PageHeader from '@/kit/PageHeader'
import Segmented from '@/kit/Segmented'
import type { TaskRow } from '@/tasks/groups'
import TaskDialog from '@/tasks/TaskDialog'
import WeekColumns from '@/kit/WeekColumns'
import EventDialog from './EventDialog'
import type { CalendarItem, EventRow } from './occurrences'
import { calendarHref, visibleRange, type CalendarViewName } from './range'

type Option = { id: string; name: string }

const VIEWS = [
  { value: 'month', label: 'Month' },
  { value: 'week', label: 'Week' },
] as const

/**
 * The calendar: the month or week title, back and forward, Today, Month or Week, New event; then the grid or
 * the columns. Changing what is shown changes the address. An event opens its dialog, a task the task's, an
 * empty day a new all-day event on it; a month day's "N more" opens its week.
 */
export default function CalendarView({
  view,
  day,
  today,
  items,
  events,
  tasks,
  people,
  projects,
  openEvent,
}: {
  view: CalendarViewName
  day: Day
  today: Day
  items: CalendarItem[]
  events: EventRow[]
  /** Every open task: the ones due here open from the calendar, and an event's dialog lists its project's. */
  tasks: TaskRow[]
  people: Option[]
  projects: Option[]
  /** An event asked for in the address (`&event=`), opened at once. */
  openEvent: EventRow | null
}) {
  const router = useRouter()
  const [editing, setEditing] = useState<{ event: EventRow | null; day: Day } | null>(openEvent ? { event: openEvent, day: openEvent.startDay } : null)
  const [task, setTask] = useState<TaskRow | null>(null)

  const step = (n: number) => (view === 'month' ? addMonths(day, n) : addDays(day, 7 * n))
  const { from, to } = visibleRange(view, day)
  const todayShown = compareDays(today, from) >= 0 && compareDays(today, to) <= 0

  const entries: CalendarEntries = {}
  for (const item of items) {
    const list = (entries[item.day] ??= [])
    if (item.kind === 'event') {
      list.push({
        key: `event ${item.id}`,
        label: item.title,
        time: item.time ? formatTime(item.time) : undefined,
        onSelect: () => {
          const event = events.find((e) => e.id === item.id)
          if (event) setEditing({ event, day: item.day })
        },
      })
    } else {
      list.push({
        key: `task ${item.id}`,
        label: item.title,
        quiet: true,
        onSelect: () => setTask(tasks.find((t) => t.id === item.id) ?? null),
      })
    }
  }

  function selectDay(selected: Day, why: 'day' | 'more') {
    if (why === 'more') router.push(calendarHref('week', selected))
    else setEditing({ event: null, day: selected })
  }

  function closeEvent() {
    setEditing(null)
    // an event opened from the address is not opened again by a reload
    if (openEvent) router.replace(calendarHref(view, day), { scroll: false })
  }

  return (
    <>
      <PageHeader
        title={view === 'month' ? formatMonth(day) : formatWeek(startOfWeek(day))}
        actions={
          <>
            <IconButton label={view === 'month' ? 'Last month' : 'Last week'} icon="left" href={calendarHref(view, step(-1))} />
            <IconButton label={view === 'month' ? 'Next month' : 'Next week'} icon="right" href={calendarHref(view, step(1))} />
            <Button href={calendarHref(view, today)}>Today</Button>
            <Segmented label="Month or week" compact options={VIEWS} value={view} onChange={(next) => router.push(calendarHref(next, day))} />
            <Button variant="primary" onClick={() => setEditing({ event: null, day: todayShown ? today : day })}>
              New event
            </Button>
          </>
        }
      />
      {view === 'month' ? (
        <MonthGrid month={day} today={today} items={entries} onSelectDay={selectDay} />
      ) : (
        <WeekColumns weekStart={startOfWeek(day)} today={today} items={entries} onSelectDay={selectDay} />
      )}
      <EventDialog open={editing !== null} event={editing?.event ?? null} day={editing?.day ?? today} today={today} tasks={tasks} projects={projects} onClose={closeEvent} />
      <TaskDialog task={task} people={people} projects={projects} onClose={() => setTask(null)} />
    </>
  )
}
