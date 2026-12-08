'use server'

import { eq, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { expenseCategories, expensePaidBy, expenses } from '@/db/schema'
import { isDay } from '@/kit/days'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { storedDateOfDay } from './dates'
import { MAX_COST_CENTS, signedCents } from './expense'

// The expenses tables are the old admin's, still live on them: rows are written its way. The category and
// paid-by columns hold the lookup's name; the date is noon UTC of the typed day (dates.ts); timestamps are set
// from here. The cost is signed: money out negative, money in positive. The person chooses the direction; the
// old admin's rule that guessed it from the name and who paid is gone on purpose.

const id = z.string().min(1).max(255)
const saveSchema = z.object({
  id: id.optional(),
  day: z.string({ error: 'Pick a day.' }).refine(isDay, 'Pick a day.'),
  name: z.string({ error: 'Write a name.' }).trim().min(1, 'Write a name.').max(500, 'Keep the name under 500 characters.'),
  vendor: z.string().trim().max(500, 'Keep the vendor under 500 characters.').default(''),
  category: z.string({ error: 'Pick a category.' }).min(1, 'Pick a category.').max(255),
  paidBy: z.string({ error: 'Pick who paid.' }).min(1, 'Pick who paid.').max(255),
  costCents: z
    .number({ error: 'Enter an amount above zero.' })
    .int('Enter an amount above zero.')
    .positive('Enter an amount above zero.')
    .max(MAX_COST_CENTS, 'That amount is too large.'),
  direction: z.enum(['out', 'in'], { error: 'Pick money out or money in.' }),
})
const byId = z.object({ id })
const lookupSchema = z.object({ name: z.string({ error: 'Write a name.' }).trim().min(1, 'Write a name.').max(60, 'Keep the name under 60 characters.') })

/** A new lookup row's colour: the column is required, and this app shows no colours. */
const LOOKUP_COLOR = '#6b7280'

const GONE = 'That expense is gone.'

function database() {
  if (!db) throw new Error('No database: the expense cannot be saved.')
  return db
}

/** A new expense, or an existing one changed (with `id`). */
export async function saveExpense(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('expenses')
    const data = saveSchema.parse(input)
    // An edit may keep the row's own category and paid-by even when they are gone from the lookups (the old
    // admin can delete lookup rows), so an old row's amount can be fixed without recategorizing it
    let stored: { category: string; paidBy: string } | undefined
    if (data.id !== undefined) {
      ;[stored] = await database().select({ category: expenses.category, paidBy: expenses.paidBy }).from(expenses).where(eq(expenses.id, data.id)).limit(1)
      if (!stored) return fail(GONE)
    }
    const [category] = await database().select({ name: expenseCategories.name }).from(expenseCategories).where(eq(expenseCategories.name, data.category)).limit(1)
    const [paidBy] = await database().select({ name: expensePaidBy.name }).from(expensePaidBy).where(eq(expensePaidBy.name, data.paidBy)).limit(1)
    const fields: Record<string, string> = {}
    if (!category && data.category !== stored?.category) fields.category = 'Pick a category from the list.'
    if (!paidBy && data.paidBy !== stored?.paidBy) fields.paidBy = 'Pick who paid from the list.'
    if (Object.keys(fields).length > 0) return fail('Check the marked fields.', fields)

    const values = {
      name: data.name,
      vendor: data.vendor,
      category: data.category,
      paidBy: data.paidBy,
      costCents: signedCents(data.costCents, data.direction),
      date: storedDateOfDay(data.day),
    }
    const now = new Date()
    if (data.id === undefined) {
      await database().insert(expenses).values({ id: crypto.randomUUID(), ...values, createdAt: now, updatedAt: now })
    } else {
      const [saved] = await database().update(expenses).set({ ...values, updatedAt: now }).where(eq(expenses.id, data.id)).returning({ id: expenses.id })
      if (!saved) return fail(GONE)
    }
    revalidatePath('/expenses')
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Deletes an expense. One already gone is ok: the person wanted it gone, and it is. */
export async function deleteExpense(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('expenses')
    const data = byId.parse(input)
    await database().delete(expenses).where(eq(expenses.id, data.id))
    revalidatePath('/expenses')
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

const TAKEN = 'That name is there already.'

/** A new category. Add-only: categories are never renamed or removed here (expenses store the name). */
export async function addExpenseCategory(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('expenses')
    const { name } = lookupSchema.parse(input)
    // One statement: the name is added only if no category has it, compared without case
    const result = await database().execute(sql`
      insert into expense_categories (id, name, color)
      select ${crypto.randomUUID()}, ${name}, ${LOOKUP_COLOR}
      where not exists (select 1 from expense_categories where lower(name) = lower(${name}))
      returning id`)
    if (result.rows.length === 0) return fail('Check the marked fields.', { name: TAKEN })
    revalidatePath('/expenses')
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** A new name for who paid. Add-only, as categories. */
export async function addPaidBy(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('expenses')
    const { name } = lookupSchema.parse(input)
    const result = await database().execute(sql`
      insert into expense_paid_by (id, name, color)
      select ${crypto.randomUUID()}, ${name}, ${LOOKUP_COLOR}
      where not exists (select 1 from expense_paid_by where lower(name) = lower(${name}))
      returning id`)
    if (result.rows.length === 0) return fail('Check the marked fields.', { name: TAKEN })
    revalidatePath('/expenses')
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
