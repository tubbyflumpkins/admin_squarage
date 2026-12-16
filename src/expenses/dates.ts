import type { Day } from '@/kit/days'

// The old admin's `expenses.date` is a timestamp without a zone. Its rows sit at 19:00, 20:00 or 00:00, and in
// every case the timestamp's own (UTC, as drizzle reads it) calendar date is the day that was typed. So the day
// is read from that date alone, and a typed day is written at noon UTC, which the old admin also shows as that day.

/** The day an expense is on: the stored timestamp's UTC date. */
export function dayOfStoredDate(at: Date | null): Day | null {
  return at === null ? null : at.toISOString().slice(0, 10)
}

/** What to store for a typed day: noon UTC of it. */
export function storedDateOfDay(day: Day): Date {
  return new Date(`${day}T12:00:00.000Z`)
}
