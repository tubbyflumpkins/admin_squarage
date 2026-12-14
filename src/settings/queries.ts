import 'server-only'
import { asc, eq, inArray } from 'drizzle-orm'
import { roleOf, type Role } from '@/auth/roles'
import { db } from '@/db'
import { settings, users } from '@/db/schema'
import { BUILD_OWNER_KEY, LEAD_TIME_KEY, PAY_BY_BANK_KEY, STRIPE_TAX_KEY, leadTimeDaysOf, payByBankOn, stripeTaxOn } from './values'

export { BUILD_OWNER_KEY, LEAD_TIME_KEY, PAY_BY_BANK_KEY, STRIPE_TAX_KEY } from './values'

/** A person who can sign in, as Settings lists them. Never their password hash. */
export interface UserSummary {
  id: string
  name: string
  email: string
  role: Role
  /** When the row was made, as an ISO string. */
  createdAt: string
}

/**
 * Everyone who can sign in, by name. Named columns only: the password hash is never read here, so it can
 * never reach a page. Every stored role is read through roleOf (labs' `user` is a creator).
 */
export async function listUsers(): Promise<UserSummary[]> {
  if (!db) throw new Error('No database: the users cannot be read.')
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, role: users.role, createdAt: users.createdAt })
    .from(users)
    .orderBy(asc(users.name), asc(users.id))
  return rows.map((row) => ({ id: row.id, name: row.name, email: row.email, role: roleOf(row.role), createdAt: row.createdAt.toISOString() }))
}

/**
 * The `lead_time_days` setting. 30 when it is unset, or when its value is not a whole number from 1 to 365.
 * With no database, or when the query fails, it throws: a page that cannot read its settings fails visibly
 * rather than quietly using the default.
 */
export async function getLeadTimeDays(): Promise<number> {
  if (!db) throw new Error('No database: the settings cannot be read.')
  const [row] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, LEAD_TIME_KEY)).limit(1)
  return leadTimeDaysOf(row?.value)
}

/**
 * Who an order's build tasks go to: the user the `build_owner_id` setting names. Null (nobody) when it is unset
 * or when no user has that id, which the read itself decides: the setting is joined to the user it names.
 */
export async function getBuildOwnerId(): Promise<string | null> {
  if (!db) throw new Error('No database: the settings cannot be read.')
  const [owner] = await db
    .select({ id: users.id })
    .from(settings)
    .innerJoin(users, eq(users.id, settings.value))
    .where(eq(settings.key, BUILD_OWNER_KEY))
    .limit(1)
  return owner?.id ?? null
}

/**
 * The Stripe switches, both in one read: `tax` (stripe_tax, off when unset) and `bank` (pay_by_bank, on when
 * unset); a value that is neither stored word reads as the default. Throws with no database or a failed read,
 * as the lead time does.
 */
export async function getStripeSettings(): Promise<{ tax: boolean; bank: boolean }> {
  if (!db) throw new Error('No database: the settings cannot be read.')
  const rows = await db
    .select({ key: settings.key, value: settings.value })
    .from(settings)
    .where(inArray(settings.key, [STRIPE_TAX_KEY, PAY_BY_BANK_KEY]))
    .limit(2)
  const stored = (key: string) => rows.find((row) => row.key === key)?.value
  return { tax: stripeTaxOn(stored(STRIPE_TAX_KEY)), bank: payByBankOn(stored(PAY_BY_BANK_KEY)) }
}
