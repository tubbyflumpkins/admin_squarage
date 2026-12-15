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

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function split(day: Day): [number, number, number] {
  const [y, m, d] = day.split('-').map(Number)
  return [y, m, d]
}

/** Whole days from `from` to `to`, negative when `to` comes first (calendar arithmetic, no time zones involved). */
export function countDays(from: Day, to: Day): number {
  const [fy, fm, fd] = split(from)
  const [ty, tm, td] = split(to)
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000)
}

/** "Today", "Tomorrow", "Dec 13" in this year, "Jan 15, 2027" in another. */
export function formatDay(day: Day, today: Day): string {
  const ahead = countDays(today, day)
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

const studioClock = new Intl.DateTimeFormat('en-US', { timeZone: STUDIO_TIME_ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })

/** The studio's time of day at a moment, 'HH:MM' (for formatTime). */
export function timeOfInstant(at: Date): string {
  const parts = Object.fromEntries(studioClock.formatToParts(at).map((p) => [p.type, p.value]))
  return `${parts.hour}:${parts.minute}`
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

function daysInMonth(year: number, month: number): number {
  // Day 0 of the next month is the last day of this one
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function dayOf(year: number, month: number, d: number): Day {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** The same day of the month `n` months on (back, when negative), clamped to that month: Jan 31 and one is Feb 28. */
export function addMonths(day: Day, n: number): Day {
  const [y, m, d] = split(day)
  const index = y * 12 + (m - 1) + n
  const year = Math.floor(index / 12)
  const month = index - year * 12 + 1
  return dayOf(year, month, Math.min(d, daysInMonth(year, month)))
}

/** The first day of the month `day` is in. */
export function startOfMonth(day: Day): Day {
  return `${day.slice(0, 8)}01`
}

/** The last day of the month `day` is in. */
export function endOfMonth(day: Day): Day {
  const [y, m] = split(day)
  return dayOf(y, m, daysInMonth(y, m))
}

/** Every day from `from` to `to`, both included; none when `to` comes first. */
export function daysBetween(from: Day, to: Day): Day[] {
  const days: Day[] = []
  for (let i = 0, n = countDays(from, to); i <= n; i++) days.push(addDays(from, i))
  return days
}

/** The day of the week, counted from Monday: Monday 0 … Sunday 6. */
export function weekdayOf(day: Day): 0 | 1 | 2 | 3 | 4 | 5 | 6 {
  return ((new Date(toUtc(day)).getUTCDay() + 6) % 7) as 0 | 1 | 2 | 3 | 4 | 5 | 6
}

/** A time of day 'HH:MM' as people say it: "9am", "2:30pm", "12am" (midnight), "12pm" (noon). */
export function formatTime(time: string): string {
  const [h, m] = time.split(':').map(Number)
  const hour = h % 12 === 0 ? 12 : h % 12
  return `${hour}${m === 0 ? '' : `:${String(m).padStart(2, '0')}`}${h < 12 ? 'am' : 'pm'}`
}

/** "December 2026": the month `day` is in. */
export function formatMonth(day: Day): string {
  const [y, m] = split(day)
  return `${MONTH_NAMES[m - 1]} ${y}`
}

/** "Jan" for 1, "Dec" for 12: a month of the year named short, as a chart's month labels. */
export function shortMonth(month: number): string {
  return MONTHS[month - 1]
}

/** "Wednesday, December 9": a day named in full, for a screen reader. */
export function formatLongDay(day: Day): string {
  const [, m, d] = split(day)
  return `${WEEKDAY_NAMES[weekdayOf(day)]}, ${MONTH_NAMES[m - 1]} ${d}`
}

/** The week that starts on `weekStart`: "Dec 7 to 13, 2026", "Nov 30 to Dec 6, 2026", "Dec 28, 2026 to Jan 3, 2027". */
export function formatWeek(weekStart: Day): string {
  const end = addDays(weekStart, 6)
  const [sy, sm, sd] = split(weekStart)
  const [ey, em, ed] = split(end)
  if (sy !== ey) return `${MONTHS[sm - 1]} ${sd}, ${sy} to ${MONTHS[em - 1]} ${ed}, ${ey}`
  if (sm !== em) return `${MONTHS[sm - 1]} ${sd} to ${MONTHS[em - 1]} ${ed}, ${ey}`
  return `${MONTHS[sm - 1]} ${sd} to ${ed}, ${ey}`
}
