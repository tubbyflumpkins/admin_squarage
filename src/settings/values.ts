// The office's settings as stored: their keys, and how a stored value is read. Pure, no database: the pages'
// reads (queries.ts) and the carry-over script, which reads the table over its own connection, share these.

/** The settings row the lead time is stored in; saveLeadTime writes the same key. */
export const LEAD_TIME_KEY = 'lead_time_days'
/** The settings row that names who an order's build tasks go to; saveBuildOwner writes the same key. */
export const BUILD_OWNER_KEY = 'build_owner_id'

const DEFAULT_LEAD_TIME_DAYS = 30

/** The lead time a stored value means: a whole number of days from 1 to 365. Anything else, or no row, is 30. */
export function leadTimeDaysOf(stored: string | null | undefined): number {
  const value = stored?.trim() ?? ''
  const days = /^\d{1,3}$/.test(value) ? Number(value) : 0
  return days >= 1 && days <= 365 ? days : DEFAULT_LEAD_TIME_DAYS
}
