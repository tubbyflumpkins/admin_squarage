import type { Metadata } from 'next'
import { canSee, requireSection } from '@/auth/access'
import CalendarView from '@/calendar/CalendarView'
import { calendarItems } from '@/calendar/occurrences'
import { getEvent, listEvents } from '@/calendar/queries'
import { parseCalendarAddress, visibleRange } from '@/calendar/range'
import { todayInStudio } from '@/kit/days'
import { listProjectNames } from '@/projects/queries'
import { listOpenTasks, listPeople } from '@/tasks/queries'

export const metadata: Metadata = { title: 'Calendar · Squarage Admin' }

type Params = Record<string, string | string[] | undefined>

/** `/calendar?view=month|week&day=YYYY-MM-DD` (month and today by default), `&event=<id>` to open one. */
export default async function CalendarPage({ searchParams }: { searchParams: Promise<Params> }) {
  const user = await requireSection('calendar')
  const params = await searchParams
  const today = todayInStudio()
  const { view, day } = parseCalendarAddress(params, today)
  const { from, to } = visibleRange(view, day)
  const eventId = Array.isArray(params.event) ? params.event[0] : params.event
  const [events, tasks, people, projects, openEvent] = await Promise.all([
    listEvents(from, to, user.role),
    listOpenTasks({ viewer: user.role }),
    listPeople(),
    listProjectNames(),
    eventId ? getEvent(eventId, user.role) : null,
  ])
  return (
    <CalendarView
      view={view}
      day={day}
      today={today}
      items={calendarItems(events, tasks, from, to)}
      events={events}
      tasks={tasks}
      people={people}
      projects={projects}
      openEvent={openEvent}
      canOpenOrders={canSee(user.role, 'orders')}
    />
  )
}
