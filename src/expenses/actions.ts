'use server'

import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { expenseCategories, expensePaidBy, expenses } from '@/db/schema'
import { isDay } from '@/kit/days'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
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
    revalidateOffice()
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
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

const TAKEN = 'That name is there already.'

/** A new category, with no expenses yet. */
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
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** A new name for who paid, as a category. */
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
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

// Renaming and removing a category or paid-by. Expenses store the lookup's name, not its id, so each is one
// statement that changes the lookup row and the expenses that store its name together (one statement is
// atomic, and the Neon HTTP driver has no interactive transactions). The table and column come from this map,
// never from the caller.
const LOOKUP_TABLES = {
  category: { table: sql.raw('expense_categories'), column: sql.raw('category') },
  paidBy: { table: sql.raw('expense_paid_by'), column: sql.raw('paid_by') },
} as const
const kind = z.enum(['category', 'paidBy'])
const renameSchema = lookupSchema.extend({ kind, id })
const removeSchema = z.object({ kind, id, moveToId: id.optional() })

const LOOKUP_GONE = 'That name is gone.'

/**
 * A category or paid-by renamed, and every expense that stores its old name with it. A name another one has
 * already (compared without case) is refused. The expenses' `updated_at` is left as it was: a rename is not an
 * edit of the expense.
 */
export async function renameExpenseLookup(input: unknown): Promise<ActionResult<{ moved: number }>> {
  try {
    await requireSectionForAction('expenses')
    const data = renameSchema.parse(input)
    const { table, column } = LOOKUP_TABLES[data.kind]
    const result = await database().execute(sql`
      with old as (select id, name from ${table} where id = ${data.id}),
      renamed as (
        update ${table} l set name = ${data.name} from old
        where l.id = old.id and not exists (select 1 from ${table} o where lower(o.name) = lower(${data.name}) and o.id <> ${data.id})
        returning l.id
      ),
      moved as (
        update expenses e set ${column} = ${data.name} from old
        where e.${column} = old.name and old.name <> ${data.name} and exists (select 1 from renamed)
        returning e.id
      )
      select (select count(*) from old)::int as found, (select count(*) from renamed)::int as renamed, (select count(*) from moved)::int as moved`)
    const row = result.rows[0] as { found: number; renamed: number; moved: number } | undefined
    if (!row || Number(row.found) === 0) return fail(LOOKUP_GONE)
    if (Number(row.renamed) === 0) return fail('Check the marked fields.', { name: TAKEN })
    revalidateOffice()
    return ok({ moved: Number(row.moved) })
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * A category or paid-by removed. One no expense stores goes at once. One that expenses store goes only with
 * `moveToId`, another of the same kind: its expenses take that name in the same statement. Without it nothing
 * is written and the answer says how many would need moving. One already gone is ok.
 */
export async function removeExpenseLookup(input: unknown): Promise<ActionResult<{ moved: number }>> {
  try {
    await requireSectionForAction('expenses')
    const data = removeSchema.parse(input)
    const { table, column } = LOOKUP_TABLES[data.kind]
    const moveToId = data.moveToId ?? null
    const result = await database().execute(sql`
      with old as (select id, name from ${table} where id = ${data.id}),
      target as (select name from ${table} where id = ${moveToId} and id <> ${data.id}),
      used as (select count(*)::int as n from expenses e join old on e.${column} = old.name),
      gone as (
        delete from ${table} l using old
        where l.id = old.id and ((select n from used) = 0 or exists (select 1 from target))
        returning l.id
      ),
      moved as (
        update expenses e set ${column} = (select name from target) from old
        where e.${column} = old.name and exists (select 1 from gone) and exists (select 1 from target)
        returning e.id
      )
      select (select count(*) from old)::int as found, (select n from used) as used, (select count(*) from target)::int as target,
        (select count(*) from gone)::int as gone, (select count(*) from moved)::int as moved`)
    const row = result.rows[0] as { found: number; used: number; target: number; gone: number; moved: number } | undefined
    if (!row || Number(row.found) === 0) return ok({ moved: 0 })
    if (Number(row.gone) === 0) {
      if (moveToId !== null) return fail('Check the marked fields.', { moveToId: 'Pick where its expenses go.' })
      const used = Number(row.used)
      return fail(`Move its ${used} ${used === 1 ? 'expense' : 'expenses'} first.`)
    }
    revalidateOffice()
    return ok({ moved: Number(row.moved) })
  } catch (error) {
    return failureOf(error)
  }
}
