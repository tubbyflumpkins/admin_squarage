import { eq } from 'drizzle-orm'
import { db } from '@/db'
import { settings } from '@/db/schema'

const DEFAULT_LEAD_TIME_DAYS = 30

/** The `lead_time_days` setting: a whole number of days above zero, 30 when it is unset or unreadable. */
export async function getLeadTimeDays(): Promise<number> {
  if (!db) return DEFAULT_LEAD_TIME_DAYS
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, 'lead_time_days')).limit(1)
  const value = row?.value.trim() ?? ''
  const days = /^\d+$/.test(value) ? Number(value) : 0
  return days > 0 ? days : DEFAULT_LEAD_TIME_DAYS
}
