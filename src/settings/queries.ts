import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { settings } from '@/db/schema'

const DEFAULT_LEAD_TIME_DAYS = 30

/**
 * The `lead_time_days` setting. 30 when it is unset, or when its value is not a whole number from 1 to 365.
 * With no database, or when the query fails, it throws: a page that cannot read its settings fails visibly
 * rather than quietly using the default.
 */
export async function getLeadTimeDays(): Promise<number> {
  if (!db) throw new Error('No database: the settings cannot be read.')
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, 'lead_time_days')).limit(1)
  const value = row?.value.trim() ?? ''
  const days = /^\d{1,3}$/.test(value) ? Number(value) : 0
  return days >= 1 && days <= 365 ? days : DEFAULT_LEAD_TIME_DAYS
}
