import { addDays, type Day } from '@/kit/days'

/** How a task comes back once done. The same four as the tasks table's check (`TASK_REPEATS` in the schema). */
export const REPEATS = ['weekly', 'monthly', 'quarterly', 'yearly'] as const
export type Repeat = (typeof REPEATS)[number]

export const REPEAT_LABELS: Record<Repeat, string> = {
  weekly: 'Every week',
  monthly: 'Every month',
  quarterly: 'Every three months',
  yearly: 'Every year',
}

const MONTHS_ON: Record<Exclude<Repeat, 'weekly'>, number> = { monthly: 1, quarterly: 3, yearly: 12 }

function daysInMonth(year: number, month: number): number {
  if (month === 2) return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0 ? 29 : 28
  return [4, 6, 9, 11].includes(month) ? 30 : 31
}

/** The day of the month a due day falls on: what a monthly, quarterly or yearly series aims for. */
export function anchorDayOf(due: Day): number {
  return Number(due.slice(8, 10))
}

/**
 * The due day of the task that follows `due` in its series. Weekly is seven days on. Monthly, quarterly and
 * yearly move the month on and aim for `anchorDay`, clamped to that month's length, so a series set on the
 * 31st falls on Feb 28 and comes back to Mar 31.
 */
export function nextDueDay(due: Day, repeat: Repeat, anchorDay: number): Day {
  if (repeat === 'weekly') return addDays(due, 7)
  const [y, m] = due.split('-').map(Number)
  const index = y * 12 + (m - 1) + MONTHS_ON[repeat]
  const year = Math.floor(index / 12)
  const month = (index % 12) + 1
  const day = Math.min(Math.max(1, anchorDay), daysInMonth(year, month))
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

/**
 * The anchor a task keeps after a save. No repeat (or no due day), none. A series whose due day is unchanged
 * keeps the anchor it has, so the Feb 28 copy of a series set on the 31st, saved for a typo, still aims for
 * the 31st. A repeat newly set, or a due day moved, aims for the new day.
 */
export function anchorAfterSave(
  stored: { dueDay: Day | null; repeat: Repeat | null; repeatAnchorDay: number | null } | undefined,
  saved: { dueDay: Day | null; repeat: Repeat | null },
): number | null {
  if (saved.repeat === null || saved.dueDay === null) return null
  if (stored && stored.repeat !== null && stored.dueDay === saved.dueDay && stored.repeatAnchorDay !== null) return stored.repeatAnchorDay
  return anchorDayOf(saved.dueDay)
}
