---
name: expenses
description: Use when changing the expenses page, its figures or filter, how an expense is stored (its sign, its day), the categories and paid-by names, or when adding expenses from a bank statement with scripts/add-expenses.ts
---

# Expenses

Thomas's and Dylan's record of money out and money in. Admins only: the page calls `requireSection('expenses')` (a creator lands on Home), every action `requireSectionForAction('expenses')`. It replaces the old admin's expenses page **on the same tables**, `expenses`, `expense_categories` and `expense_paid_by`, whose shape never changes: the old admin is still live on them until the swap.

## Files

```
src/expenses/dates.ts          dayOfStoredDate, storedDateOfDay (pure)
src/expenses/expense.ts        ExpenseRow, directionOf, signedCents, summarize, spendOf (pure, client-safe)
src/expenses/filter.ts         ExpenseFilter, readFilter, filterHref: the filter in the address (pure)
src/expenses/queries.ts        listExpenses(filter), listSpend(year), expenseYears,
                               listExpenseLookups() (each category and paid-by with its id and how many expenses use it)
src/expenses/actions.ts        saveExpense, deleteExpense, addExpenseCategory, addPaidBy, renameExpenseLookup, removeExpenseLookup (section expenses)
src/expenses/ExpenseList.tsx   the List; a row opens the dialog; its menu's Delete asks first in a small dialog
src/expenses/ExpenseDialog.tsx the form (formOf): name, vendor, category, paid by, Money out or in, date, amount; guarded by useCloseGuard
src/expenses/ExpenseActions.tsx  the header: Add expense, and a menu: Categories, Paid by
src/expenses/ExpenseLookups.tsx  the one dialog per kind: each name with its count, Rename and Remove in its row menu, a line to add one
src/expenses/ExpenseFilter.tsx year, month, category, paid by: Selects that write the address
src/expenses/Amount.tsx        a cost as the list shows it
src/app/(office)/expenses/page.tsx
src/expenses/ExpenseTabs.tsx   List | Where the money goes, the two views (Tabs, in the address)
src/expenses/breakdown.ts      PERIODS, readPeriod, periodHref, periodRange, breakdown(rows, period, today) (pure)
src/expenses/BreakdownView.tsx the totals, By category and By who paid (ShareBars, then a List to the cent), Month by month or Year by year (BarChart, then a List)
src/app/(office)/expenses/breakdown/page.tsx
scripts/add-expenses.ts        the entry: .env.local, the file, the console
scripts/addExpenses.ts         runAddExpenses(args, deps): the run, with its database handed in (unit-tested)
scripts/addExpensesDatabase.ts loadLookups, insertExpenses (one transaction), databaseDeps(url)
scripts/expenseRows.ts         checkRows, rowsToAdd, formatTable (pure)
tests/e2e/expenses.spec.ts
tests/e2e/expense-lookups.spec.ts  add, rename, move and remove its own categories
tests/e2e/add-expenses.spec.ts no browser: the script's own --apply on the copy, and a refused batch adding nothing
```

## The sign is the truth

`cost_cents` is signed integer cents: **negative is money out, positive is money in.** About a quarter of the real rows are money in (Shopify and Venmo payouts, interest, refunds, the owners' transfers into the business).

- `ExpenseRow.costCents` is the stored value, signed. `directionOf(costCents)` (`> 0` is in) is the only place the sign is read; `signedCents(cents, direction)` the only place it is made.
- `saveExpense` takes the typed amount as positive cents (zero, negative, fractional, missing or over `MAX_COST_CENTS`, $9,999,999.99, is `fields.costCents`) and `direction: 'out' | 'in'`, required, and stores `-cents` or `+cents`. The script uses the same cap.
- The dialog has a `Segmented` "Money out" / "Money in" above the amount. A new expense starts on Money out; an existing one opens on its stored direction with the amount shown without its sign, so a save that leaves the switch alone keeps the sign.
- The list shows the amount without a sign, to the cent, right aligned. Money in is green with a leading "+" and is read as "Money in:" by a screen reader (`Amount.tsx`), never colour alone.
- **The old admin's automatic rule is gone on purpose.** It guessed the sign (`applyCostSign` in its `lib/expenseUtils.ts`: income if paid by anyone but Squarage, the Revenue category, or a name like "refund" or "interest deposit"), and the stored rows do not all follow it. Here the person chooses. Never bring the guess back, and never recompute a stored sign.
- Trap whenever both apps write the database (before the swap of 2026-12-15, or after a rollback): an edit made in the old admin (name, cost, category or paid by) re-applies its own rule to that row, and can flip a sign set here.

## The figures

`summarize(rows)` works on the very rows the list shows (the page calls it on `listExpenses`' result; never a second query): **Spent** is money out as a positive amount (the old admin's "Total Spend"), **Money in** its sum, **Top category** the category with the most money out and that sum (money in never counts; a tie goes to the first by name; with no money out it reads "None", "No money out": the app writes an empty value in words, as "No date" and "Nobody"). For All years on the copy, Spent is $6,290.44, the sum of the 67 negative rows.

**Numbers** (the orders skill) draws a year's money out beside revenue: `listSpend(year)` is `spendOf` on `listExpenses`' rows for that year, money out only (`directionOf`), as positive amounts on their days; a row with no day is in no month. Change the sign or the day rule here and Numbers follows.

## Where the money goes

`/expenses/breakdown` (a tab of Expenses, not in the bar; section `expenses`). Dylan asked for "a mild analysis page" (2026-12-17). The period is `?period=this-month|last-month|this-year|last-year|all`, this year by default (the bare page). The page reads every expense (`listExpenses` with no filter) and `breakdown` works it out:

- **Money out only** in the splits (`directionOf`): Spent, the count, by category, by who paid, largest first then by name. Money in is a second Stat beside it, never in the bars.
- Over time: month by month for a year (this year up to the current month, or on to a later month an expense is already dated in, so the bars add up to Spent; last year all twelve), **year by year for All** (from the first year with an expense: months across years would be too many bars at phone width), and **nothing for a single month** (one bar says nothing the total does not).
- A row with no day counts only toward All, in no month or year.
- A $0.00 row moves no money: it is in no count and no bar.
- **By category is gross spend.** A refund is money in, which is one figure beside Spent and never in the splits, so a refunded purchase still counts in its category's bar.
- Bars write whole dollars (`ShareBars`, `BarChart`); the List under each writes the cent, with each row's share of the total ("<1%" for a sliver).
- It reads whatever rows are stored: typed, imported, or one day fed from a bank. Nothing in it assumes an expense was typed by hand.

## Days

`expenses.date` is a timestamp without a zone. The old admin wrote local noon from a browser in Los Angeles (stored 19:00 or 20:00) and its import wrote midnight (00:00); in every case the timestamp's own date is the day that was typed. So `dayOfStoredDate` reads the UTC date (drizzle reads a zoneless timestamp as UTC), and `storedDateOfDay` writes noon UTC of the typed day, which the old admin also shows as that day. `listExpenses` filters with `extract(year|month from date)`, the same date. Careful when reading the column with the raw Neon driver: it parses a zoneless timestamp in the machine's zone; read it with `to_char` (as the script does) or through drizzle.

## The filter

`/expenses?year=2025&month=3&category=Materials&paidBy=Dylan`. No year is the current studio year; `year=all` is every year; a month is 1 to 12; anything unreadable falls back to the default (`readFilter`). `filterHref` writes only what differs from the defaults. The page reads it on the server, so reload, back and a shared link work.

## Categories and paid-by

The `category` and `paid_by` columns hold the lookup's **name**, not its id (the old admin's shape, kept). So a rename or a removal has to change the expenses with the lookup, and each is **one statement** (a CTE: the Neon HTTP driver has no interactive transactions, and one statement is atomic):

- `renameExpenseLookup({ kind, id, name })` renames the row and sets every expense storing its old name to the new one. A name another row has, compared without case, is `fields.name` "That name is there already."; a row gone is "That name is gone.". The expenses' `updated_at` is not touched: a rename is not an edit of the expense.
- `removeExpenseLookup({ kind, id, moveToId? })` deletes an unused row at once. A used one goes only with `moveToId` (another row of the same kind): its expenses take that name in the same statement, then it goes. Without one nothing is written and the answer is "Move its 12 expenses first."; a bad target is `fields.moveToId`. One already gone is ok.
- The table and column come from a fixed map in `actions.ts` (`LOOKUP_TABLES`), never from the caller.
- The page's menu has Categories and Paid by; each opens `ExpenseLookupsDialog`: the names with "12 expenses" or "Unused", a row menu (Rename, Remove; Remove asks "Move its 12 expenses to" with the others in a Select, or says "No expense uses it."), and a line to add one. Counts come from `listExpenseLookups`, read with the page.
- Expenses arriving some other way (the import script today, a bank feed later) store names too; a name with no lookup row is kept by the edit rule below and simply is not in the dialog.

`addExpenseCategory` and `addPaidBy` are one statement each that inserts only when no name matches without case, with colour `#6b7280` (the column is required; this app shows no colours) and a UUID id. `saveExpense` refuses a category or paid-by not in its lookup (`fields.category`, `fields.paidBy`), except that an edit may keep the row's own stored value even when it has gone from the lookup (the old admin can delete lookup rows), so an old row's amount can be fixed without recategorizing it. A new expense always needs lookup values. The dialog keeps a row's own category and paid-by in its pickers for the same reason.

Old ids are 7-character random strings or UUIDs; new ones are `crypto.randomUUID()`. `created_at` and `updated_at` are set from here; an edit sets only `updated_at`.

## Adding expenses from a statement

When Dylan or Thomas hands over a bank or card statement:

1. Read it and write a JSON array to a scratch file, one row per line item: `{ "date": "2026-11-14", "name": "Home Depot", "vendor": "Home Depot", "category": "Materials", "paidBy": "Squarage", "cost": "37.23" }`. `cost` is positive: a string is dollars, a number is cents. Add `"direction": "in"` for money coming in (payouts, refunds, interest, transfers in); leave it out for money going out. Category and paid-by must be names already in the lookups (the script lists unknown ones; ask before adding a new one on the page).
2. Dry run: `npx tsx scripts/add-expenses.ts <file.json>`. It prints the database's host label first (check it is the one you mean), then a table with each row's way and amount and what is wrong: a bad date, an unknown category or paid-by, a cost that is unreadable, not above zero or over $9,999,999.99, no name, a vendor that is not text, a bad direction. A row that matches a stored expense on date, name and signed cost is a duplicate (likely already entered), and so are two rows of the file alike on those three ("same as row 3"): check the statement before including them.
3. Fix the file until no row fails. Show the person the table and ask before writing.
4. Only with their go: `--apply --host <label>`, the label the dry run printed; any other label, or none, is refused before anything is read or written. It adds nothing while any row fails, skips duplicates unless `--include-duplicates`, and sends every insert in one transaction (the Neon HTTP driver's `sql.transaction`), so a failure most likely adds none of them. It then prints the failure's safe line (`safeErrorLine`: a fixed line and a code, never the message) and says to run the dry run, where "duplicate of a stored expense" shows what landed, in case the database committed and its answer was lost.

## Traps

- The 89 expenses on the copy are real and Dylan reads them. The e2e spec names its rows `E2E expenses: …`, deletes them by that prefix (`deleteExpensesNamed`) after each test, pass or fail, adds no category or paid-by, and works out its expectations from what the page showed first. `tests/e2e/expense-lookups.spec.ts` makes its own categories, named `E2E expense lookups: …`, and deletes them (`deleteExpenseLookupsNamed`) after its expenses; it never renames, moves or removes a real one.
- Never `--apply` the script in a test or while trying it out.
- **Two people on the lookups at once can leave expenses on a name with no lookup row.** Each rename and remove is one statement under READ COMMITTED, with no lock on the target: one person removes A moving to B while another removes or renames B, or moves B to A; `saveExpense` checks the lookup and inserts in separate statements, so it can race a rename or remove; two renames to one new name (or an add racing a rename) can make two rows of the same name, since there is no unique index (one needs a migration). Nothing is lost: the expense keeps its text, the edit rule lets it be saved as it is, and it shows in the list and in Where the money goes under that name. **The way out:** add the missing name back in the Categories or Paid by dialog (the expenses join it at once, they store the name), then rename or remove it there as usual; a duplicate is removed with its expenses moved to the other. Not made Serializable on purpose (the review round of 2026-12-17: two people rarely act on the lookups at once).
- **The old admin saves its whole lookup list** and deletes the lookup rows its open page does not know (its expenses save syncs categories and paid-by the way its quick links save does). So whenever both apps write the same database (before the swap of 2026-12-15, or after a rollback), a category or paid-by added here can vanish on the old admin's next save. Expenses that store that name keep it (the edit rule above lets them be saved); add the name again here if it is needed.
- `ExpenseRow`, `directionOf` and `summarize` are in `expense.ts`, client-safe; client code imports from a `queries.ts` with `import type` only (erased at build, so no database code reaches the browser), and never imports the schema.
