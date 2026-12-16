'use server'

import bcrypt from 'bcryptjs'
import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { normalizeEmail, passwordMatches } from '@/auth/credentials'
import { db } from '@/db'
import { settings, users } from '@/db/schema'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { taxReadiness } from '@/payments/stripe'
import { BUILD_OWNER_KEY, LEAD_TIME_KEY, STRIPE_TAX_KEY } from './queries'
import { HANDLING_KEY, LOCAL_DELIVERY_KEY, SHIP_FROM_KEY, handlingSchema, localDeliverySchema, shipFromSchema } from './shippingValues'
import { SWITCH_OFF, SWITCH_ON } from './values'
import { passwordUpdate } from './passwordStatement'
import { roleUpdate } from './roleStatement'
import { passwordProblem, roleChangeProblem } from './users'

// Who can sign in, the lead time, who build tasks go to and the Stripe switches. Admins only (section settings), but changeOwnPassword, which is
// everyone's (section account). No action returns, logs or echoes a password or a hash: a failure that is not
// a refusal or a form error goes to failureOf, which logs its name, code and SQL text, never its message or
// parameters (a database error can carry a hash among them), and a form error says what is wrong, never what was typed.

/** bcrypt's cost, as the stored rows have it. */
const BCRYPT_COST = 10

const id = z.string().min(1).max(255)
const role = z.enum(['admin', 'creator'], { error: 'Pick admin or creator.' })
const password = z.string({ error: 'Enter a password.' }).superRefine((value, ctx) => {
  const problem = passwordProblem(value)
  if (problem) ctx.addIssue({ code: 'custom', message: problem })
})

const addSchema = z.object({
  name: z.string({ error: 'Write a name.' }).trim().min(1, 'Write a name.').max(255, 'Keep the name under 255 characters.'),
  email: z
    .string({ error: 'Enter an email address.' })
    .transform(normalizeEmail)
    .pipe(z.email('Enter an email address.').max(255, 'Keep the email under 255 characters.')),
  role,
  password,
})
const roleSchema = z.object({ id, role })
const resetSchema = z.object({ id, password })
const leadTimeSchema = z.object({
  days: z.number({ error: 'Enter a whole number from 1 to 365.' }).int('Enter a whole number from 1 to 365.').min(1, 'Enter a whole number from 1 to 365.').max(365, 'Enter a whole number from 1 to 365.'),
})
const buildOwnerSchema = z.object({ userId: z.string({ error: 'Pick someone from the list.' }).min(1, 'Pick someone from the list.').max(255, 'Pick someone from the list.').nullable() })
const switchSchema = z.object({ on: z.boolean({ error: 'Turn it on or off.' }) })
const ownSchema = z.object({
  current: z.string({ error: 'Enter your current password.' }).min(1, 'Enter your current password.').max(1000, 'That is not your current password.'),
  next: password,
})

const GONE = 'That person is gone.'
const CHECK = 'Check the marked fields.'
const EMAIL_TAKEN = 'Someone has that email already.'

function database() {
  if (!db) throw new Error('No database: settings cannot be saved.')
  return db
}

/** The unique index on users' email refusing a row (Postgres 23505 on users_email_unique), on the error or the driver's error it wraps. */
function isEmailTaken(error: unknown): boolean {
  for (let at: unknown = error, depth = 0; at && typeof at === 'object' && depth < 4; at = (at as { cause?: unknown }).cause, depth++) {
    const { code, constraint } = at as { code?: unknown; constraint?: unknown }
    if (code === '23505') return constraint === 'users_email_unique'
  }
  return false
}

/** A new person who can sign in. Their email is stored trimmed and lower case; one already there, in any case, is refused. */
export async function addUser(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('settings')
    const data = addSchema.parse(input)
    const hash = await bcrypt.hash(data.password, BCRYPT_COST)
    // One statement: the row goes in only if no stored email matches without case. Two adds at once of the
    // same email both pass that check, and the unique index on the stored (lower-case) email refuses the second
    let added: { rows: unknown[] }
    try {
      added = await database().execute(sql`
        insert into users (id, name, email, password, role)
        select ${crypto.randomUUID()}, ${data.name}, ${data.email}, ${hash}, ${data.role}
        where not exists (select 1 from users where lower(email) = ${data.email})
        returning id`)
    } catch (error) {
      if (isEmailTaken(error)) return fail(CHECK, { email: EMAIL_TAKEN })
      throw error
    }
    if (added.rows.length === 0) return fail(CHECK, { email: EMAIL_TAKEN })
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Makes a person an admin or a creator. Never your own role, and never the last admin a creator. */
export async function setUserRole(input: unknown): Promise<ActionResult> {
  try {
    const actor = await requireSectionForAction('settings')
    const data = roleSchema.parse(input)
    // For the friendly answer only: the write below holds both rules itself
    const people = await database().select({ id: users.id, role: users.role }).from(users)
    if (!people.some((person) => person.id === data.id)) return fail(GONE)
    const admins = people.filter((person) => person.role === 'admin').map((person) => person.id)
    const problem = roleChangeProblem({ actorId: actor.id, targetId: data.id, newRole: data.role, admins })
    if (problem) return fail(problem)

    const result = await database().execute<{ found: boolean; changed: boolean }>(roleUpdate({ actorId: actor.id, targetId: data.id, role: data.role }))
    const [row] = result.rows
    if (!row?.found) return fail(GONE)
    if (!row.changed) return fail(data.role === 'creator' ? 'There has to be one admin.' : 'That did not save. Try again.')
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Whether passwordUpdate wrote: the new hash and the cutoff, together. */
async function setPassword(args: Parameters<typeof passwordUpdate>[0]): Promise<boolean> {
  const result = await database().execute<{ changed: boolean }>(passwordUpdate(args))
  return result.rows[0]?.changed === true
}

/**
 * Sets another person's password, and signs them out everywhere they signed in before it (their session cutoff,
 * written in the same statement). Your own is changed on /account, with your current one.
 */
export async function resetUserPassword(input: unknown): Promise<ActionResult> {
  try {
    const actor = await requireSectionForAction('settings')
    const data = resetSchema.parse(input)
    if (data.id === actor.id) return fail('Change your own password on your account page.')
    const hash = await bcrypt.hash(data.password, BCRYPT_COST)
    if (!(await setPassword({ userId: data.id, hash }))) return fail(GONE)
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** The order lead time in days, 1 to 365: one upsert of the setting getLeadTimeDays reads. */
export async function saveLeadTime(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('settings')
    const { days } = leadTimeSchema.parse(input)
    const value = String(days)
    await database()
      .insert(settings)
      .values({ key: LEAD_TIME_KEY, value, updatedAt: new Date() })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } })
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Who an order's build tasks go to: a person, or nobody (null), which removes the setting. The id is stored
 * only if a user has it: the upsert takes it from the users table itself, so a made-up id writes nothing.
 */
export async function saveBuildOwner(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('settings')
    const { userId } = buildOwnerSchema.parse(input)
    if (userId === null) {
      await database().delete(settings).where(eq(settings.key, BUILD_OWNER_KEY))
    } else {
      const stored = await database().execute(sql`
        insert into settings (key, value, updated_at)
        select ${BUILD_OWNER_KEY}, u.id, now() from users u where u.id = ${userId}
        on conflict (key) do update set value = excluded.value, updated_at = excluded.updated_at
        returning key`)
      if (stored.rows.length === 0) return fail(CHECK, { userId: 'Pick someone from the list.' })
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** One upsert of a JSON setting. Its caller is guarded and has checked the value. */
async function storeJson(key: string, value: unknown): Promise<ActionResult> {
  const text = JSON.stringify(value)
  await database()
    .insert(settings)
    .values({ key, value: text, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value: text, updatedAt: new Date() } })
  revalidateOffice()
  return ok()
}

/** Where parcels are sent from (the studio): name, street, line 2, city, state, ZIP and phone. */
export async function saveShipFrom(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('settings')
    return await storeJson(SHIP_FROM_KEY, shipFromSchema.parse(input))
  } catch (error) {
    return failureOf(error)
  }
}

/** Local delivery: whether it is offered, the radius in miles from the ship-from ZIP, and its fee in cents (0 allowed). */
export async function saveLocalDelivery(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('settings')
    return await storeJson(LOCAL_DELIVERY_KEY, localDeliverySchema.parse(input))
  } catch (error) {
    return failureOf(error)
  }
}

/** The handling added to every carrier offer, in cents (0 allowed). */
export async function saveShippingHandling(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('settings')
    return await storeJson(HANDLING_KEY, handlingSchema.parse(input))
  } catch (error) {
    return failureOf(error)
  }
}

/** One upsert of a switch: on or off, stored as the words stripeTaxOn reads. Its caller is guarded. */
async function storeSwitch(key: string, input: unknown): Promise<ActionResult> {
  const { on } = switchSchema.parse(input)
  const value = on ? SWITCH_ON : SWITCH_OFF
  await database()
    .insert(settings)
    .values({ key, value, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } })
  revalidateOffice()
  return ok()
}

/** Said when the tax switch is turned on while Stripe's tax settings are not complete. */
const TAX_NOT_SET_UP = 'Stripe Tax is not set up yet. Add your business address in Stripe first.'
/** Said when the tax switch is turned on with a key set and Stripe Tax's settings could not be read. */
const TAX_NOT_CHECKED = 'Could not check Stripe Tax. Try again.'

/**
 * Whether Stripe works out the tax on a payment link (stripe_tax). A session made later reads it. Turning it on
 * asks Stripe first (taxReadiness) and is refused while Stripe's tax settings are not active: Stripe would refuse
 * every session, and while a key is set but Stripe Tax could not be read (`unknown`: Stripe silent, or a key
 * without read access to Tax settings and registrations). With no registration it is allowed (the card warns no
 * tax would be charged), and with no key (nothing to check). Turning it off always works and asks nothing.
 */
export async function saveStripeTax(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('settings')
    const { on } = switchSchema.parse(input)
    if (on) {
      const readiness = await taxReadiness()
      if (readiness === 'not_set_up') return fail(TAX_NOT_SET_UP)
      if (readiness === 'unknown') return fail(TAX_NOT_CHECKED)
    }
    return await storeSwitch(STRIPE_TAX_KEY, input)
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Changes the signed-in person's own password. The id is the session's, never the form's; the current password
 * is checked against that row with the compare sign-in uses. The write is held to the hash that was checked, so
 * a password changed meanwhile is not written over. It ends every session of theirs, this one too: the cutoff is
 * written in the same statement as the hash, and the form then signs them out.
 */
export async function changeOwnPassword(input: unknown): Promise<ActionResult> {
  try {
    const actor = await requireSectionForAction('account')
    const data = ownSchema.parse(input)
    if (data.next === data.current) return fail(CHECK, { next: 'Use a new password, not your current one.' })
    const [row] = await database().select({ password: users.password }).from(users).where(eq(users.id, actor.id)).limit(1)
    if (!row) return fail(GONE)
    if (!(await passwordMatches(data.current, row.password))) return fail(CHECK, { current: 'That is not your current password.' })
    const hash = await bcrypt.hash(data.next, BCRYPT_COST)
    if (!(await setPassword({ userId: actor.id, hash, heldTo: row.password }))) return fail('That did not save. Try again.')
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
