import 'server-only'
import { and, desc, eq, sql, type SQL } from 'drizzle-orm'
import { db } from '@/db'
import { expenseCategories, expensePaidBy, expenses } from '@/db/schema'
import type { Day } from '@/kit/days'
import { dayOfStoredDate } from './dates'
import { spendOf, type ExpenseRow } from './expense'
import type { ExpenseFilter } from './filter'

function database() {
  if (!db) throw new Error('No database: the expenses cannot be read.')
  return db
}

/**
 * The expenses a filter shows, newest first, those with no date last. Year and month are the stored
 * timestamp's own (the same date `dayOfStoredDate` reads). The page's figures are worked out from these rows.
 */
export async function listExpenses(filter: ExpenseFilter): Promise<ExpenseRow[]> {
  const where: SQL[] = []
  if (filter.year !== null) where.push(sql`extract(year from ${expenses.date}) = ${filter.year}`)
  if (filter.month !== null) where.push(sql`extract(month from ${expenses.date}) = ${filter.month}`)
  if (filter.category !== null) where.push(eq(expenses.category, filter.category))
  if (filter.paidBy !== null) where.push(eq(expenses.paidBy, filter.paidBy))
  const rows = await database()
    .select({
      id: expenses.id,
      date: expenses.date,
      name: expenses.name,
      vendor: expenses.vendor,
      category: expenses.category,
      paidBy: expenses.paidBy,
      costCents: expenses.costCents,
    })
    .from(expenses)
    .where(and(...where))
    .orderBy(sql`${expenses.date} desc nulls last`, desc(expenses.createdAt), expenses.id)
  return rows.map(({ date, ...row }) => ({ ...row, day: dayOfStoredDate(date) }))
}

/** A year's money out, as positive amounts on their days (`spendOf` on that year's rows): Numbers' expenses. */
export async function listSpend(year: number): Promise<{ day: Day; cents: number }[]> {
  return spendOf(await listExpenses({ year, month: null, category: null, paidBy: null }))
}

/** Every year an expense is on, newest first. */
export async function expenseYears(): Promise<number[]> {
  const rows = await database()
    .selectDistinct({ year: sql<number>`extract(year from ${expenses.date})::int` })
    .from(expenses)
    .where(sql`${expenses.date} is not null`)
  return rows.map((r) => Number(r.year)).sort((a, b) => b - a)
}

/** The category names, by name. */
export async function listExpenseCategories(): Promise<string[]> {
  const rows = await database().select({ name: expenseCategories.name }).from(expenseCategories).orderBy(sql`lower(${expenseCategories.name})`)
  return rows.map((r) => r.name)
}

/** Who can pay, by name. */
export async function listPaidBy(): Promise<string[]> {
  const rows = await database().select({ name: expensePaidBy.name }).from(expensePaidBy).orderBy(sql`lower(${expensePaidBy.name})`)
  return rows.map((r) => r.name)
}

/** A category or paid-by as the manage dialog reads it: its id, its name, and how many expenses store that name. */
export type ExpenseLookup = { id: string; name: string; uses: number }

/** Every category and paid-by, by name, each with how many expenses store its name. */
export async function listExpenseLookups(): Promise<{ categories: ExpenseLookup[]; paidBy: ExpenseLookup[] }> {
  const store = database()
  const [categories, paidBy] = await Promise.all([
    store
      .select({
        id: expenseCategories.id,
        name: expenseCategories.name,
        uses: sql<number>`(select count(*)::int from expenses e where e.category = expense_categories.name)`,
      })
      .from(expenseCategories)
      .orderBy(sql`lower(${expenseCategories.name})`, expenseCategories.id),
    store
      .select({
        id: expensePaidBy.id,
        name: expensePaidBy.name,
        uses: sql<number>`(select count(*)::int from expenses e where e.paid_by = expense_paid_by.name)`,
      })
      .from(expensePaidBy)
      .orderBy(sql`lower(${expensePaidBy.name})`, expensePaidBy.id),
  ])
  const counted = (rows: ExpenseLookup[]) => rows.map((row) => ({ ...row, uses: Number(row.uses) }))
  return { categories: counted(categories), paidBy: counted(paidBy) }
}
