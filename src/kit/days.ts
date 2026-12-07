/** A calendar day with no time, as 'YYYY-MM-DD'. Never a Date. */
export type Day = string

/** The studio's clock: "today" is the day it is in the studio, whatever the server's zone. */
export const STUDIO_TIME_ZONE = 'America/Los_Angeles'

const studioDate = new Intl.DateTimeFormat('en-US', {
  timeZone: STUDIO_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** The day it is in the studio at `now`. */
export function todayInStudio(now: Date = new Date()): Day {
  const parts = Object.fromEntries(studioDate.formatToParts(now).map((p) => [p.type, p.value]))
  return `${parts.year}-${parts.month}-${parts.day}`
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function split(day: Day): [number, number, number] {
  const [y, m, d] = day.split('-').map(Number)
  return [y, m, d]
}

/** Whole days from `from` to `to` (calendar arithmetic, no time zones involved). */
function daysBetween(from: Day, to: Day): number {
  const [fy, fm, fd] = split(from)
  const [ty, tm, td] = split(to)
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000)
}

/** "Today", "Tomorrow", "Dec 13" in this year, "Jan 15, 2027" in another. */
export function formatDay(day: Day, today: Day): string {
  const ahead = daysBetween(today, day)
  if (ahead === 0) return 'Today'
  if (ahead === 1) return 'Tomorrow'
  const [y, m, d] = split(day)
  const label = `${MONTHS[m - 1]} ${d}`
  return y === split(today)[0] ? label : `${label}, ${y}`
}

/** A day from its calendar parts, through Date.UTC, so no time zone or clock change can shift it. */
function fromUtc(ms: number): Day {
  const at = new Date(ms)
  const y = String(at.getUTCFullYear()).padStart(4, '0')
  const m = String(at.getUTCMonth() + 1).padStart(2, '0')
  const d = String(at.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function toUtc(day: Day): number {
  const [y, m, d] = split(day)
  return Date.UTC(y, m - 1, d)
}

/** The day `n` days after `day` (before it, when `n` is negative). */
export function addDays(day: Day, n: number): Day {
  const [y, m, d] = split(day)
  return fromUtc(Date.UTC(y, m - 1, d + n))
}

/** -1 when `a` comes first, 1 when `b` does, 0 for the same day. */
export function compareDays(a: Day, b: Day): -1 | 0 | 1 {
  const diff = toUtc(a) - toUtc(b)
  return diff < 0 ? -1 : diff > 0 ? 1 : 0
}

/** The Monday of the week `day` is in. Weeks start on Monday. */
export function startOfWeek(day: Day): Day {
  // getUTCDay: Sunday 0, Monday 1 … Saturday 6; days since Monday
  const sinceMonday = (new Date(toUtc(day)).getUTCDay() + 6) % 7
  return addDays(day, -sinceMonday)
}

/** The Sunday that ends the week `day` is in. */
export function endOfWeek(day: Day): Day {
  return addDays(startOfWeek(day), 6)
}

/** The studio day a moment falls on, such as the day an order was placed. */
export function dayOfInstant(at: Date): Day {
  return todayInStudio(at)
}

/** True for a real calendar date written 'YYYY-MM-DD' (no 2027-02-29, no 2026-04-31). */
export function isDay(value: string): value is Day {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = split(value)
  if (m < 1 || m > 12 || d < 1) return false
  // A day past the month's end rolls over into the next month, so it does not come back as itself
  return fromUtc(Date.UTC(y, m - 1, d)) === value
}
