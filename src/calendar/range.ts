import { endOfMonth, endOfWeek, isDay, startOfMonth, startOfWeek, type Day } from '@/kit/days'

export type CalendarViewName = 'month' | 'week'

/** The days a view shows around `day`: its week, Monday to Sunday, or its month as whole weeks, Monday first. */
export function visibleRange(view: CalendarViewName, day: Day): { from: Day; to: Day } {
  if (view === 'week') return { from: startOfWeek(day), to: endOfWeek(day) }
  return { from: startOfWeek(startOfMonth(day)), to: endOfWeek(endOfMonth(day)) }
}

type Param = string | string[] | undefined

function first(value: Param): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/** `/calendar?view=month|week&day=YYYY-MM-DD`: month and today by default; anything else falls back, never throws. */
export function parseCalendarAddress(params: { view?: Param; day?: Param }, today: Day): { view: CalendarViewName; day: Day } {
  const view = first(params.view) === 'week' ? 'week' : 'month'
  const day = first(params.day)
  return { view, day: day !== undefined && isDay(day) ? day : today }
}

/** The address of a view on a day. */
export function calendarHref(view: CalendarViewName, day: Day): string {
  return `/calendar?view=${view}&day=${day}`
}
