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
