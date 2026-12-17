import { expect, test, type Page } from '@playwright/test'
import { deleteExpenseLookupsNamed, deleteExpensesNamed, e2eDatabase as database } from './database'
import { sessionCookie } from './session'
import { admin } from './users'

// The tests' database is a branch of the copy: its categories, paid-by names and expenses are the studio's real
// ones. Every category and expense this spec makes starts "E2E expense lookups: " and is deleted after each
// test, pass or fail (the expenses first). It never renames, moves or removes a row it did not make.
const PREFIX = 'E2E expense lookups: '
async function cleanUp() {
  await deleteExpensesNamed(PREFIX)
  await deleteExpenseLookupsNamed(PREFIX)
}

test.beforeAll(cleanUp)
test.afterEach(cleanUp)

function errorsOf(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

async function openCategories(page: Page) {
  await page.getByRole('button', { name: 'More expense actions' }).click()
  await page.getByRole('menuitem', { name: 'Categories' }).click()
  return page.getByRole('dialog', { name: 'Categories' })
}

async function rowAction(page: Page, name: string, action: 'Rename' | 'Remove') {
  await page.getByRole('button', { name: `Actions for ${name}`, exact: true }).click()
  await page.getByRole('menuitem', { name: action }).click()
}

test('categories: added, one used by an expense renamed with it, then removed with its expense moved; an unused one just removed', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const first = `${PREFIX}lumber`
  const renamed = `${PREFIX}wood`
  const second = `${PREFIX}hardware`
  const spare = `${PREFIX}spare`
  const expense = `${PREFIX}expense`
  await page.goto('/expenses')

  // Three new categories, from the dialog's one line
  let dialog = await openCategories(page)
  for (const name of [first, second, spare]) {
    await dialog.getByLabel('New category').fill(name)
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog.getByRole('row').filter({ hasText: name })).toContainText('Unused')
  }
  await dialog.getByRole('button', { name: 'Done' }).click()

  // An expense in the first
  await page.getByRole('button', { name: 'Add expense' }).click()
  const add = page.getByRole('dialog', { name: 'New expense' })
  await add.getByLabel('Name').fill(expense)
  await add.getByLabel('Category').selectOption({ label: first })
  await add.getByLabel('Paid by').selectOption({ index: 1 })
  await add.getByLabel('Amount').fill('3')
  await add.getByRole('button', { name: 'Save' }).click()
  await expect(add).toBeHidden()

  // Renamed: the expense takes the new name
  dialog = await openCategories(page)
  await expect(dialog.getByRole('row').filter({ hasText: first })).toContainText('1 expense')
  await rowAction(page, first, 'Rename')
  const rename = page.getByRole('dialog', { name: `Rename ${first}` })
  await expect(rename).toContainText('Its 1 expense takes the new name.')
  await rename.getByLabel('Name').fill(renamed)
  await rename.getByRole('button', { name: 'Save' }).click()
  await expect(rename).toBeHidden()
  await expect(dialog.getByRole('row').filter({ hasText: renamed })).toContainText('1 expense')
  let [stored] = await database()`select category from expenses where name = ${expense}`
  expect(stored.category).toBe(renamed)

  // Removed while used: it asks where the expense goes, moves it, then removes it
  await rowAction(page, renamed, 'Remove')
  const remove = page.getByRole('dialog', { name: `Remove ${renamed}?` })
  await remove.getByLabel('Move its 1 expense to').selectOption({ label: second })
  await remove.getByRole('button', { name: 'Move and remove' }).click()
  await expect(remove).toBeHidden()
  await expect(dialog.getByRole('row').filter({ hasText: renamed })).toHaveCount(0)
  ;[stored] = await database()`select category from expenses where name = ${expense}`
  expect(stored.category).toBe(second)
  expect(await database()`select id from expense_categories where name = ${renamed}`).toHaveLength(0)

  // An unused one just goes
  await rowAction(page, spare, 'Remove')
  const removeSpare = page.getByRole('dialog', { name: `Remove ${spare}?` })
  await expect(removeSpare).toContainText('No expense uses it.')
  await removeSpare.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(dialog.getByRole('row').filter({ hasText: spare })).toHaveCount(0)
  expect(errors).toEqual([])
})

test('a rename to a name already there is refused on the field', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const one = `${PREFIX}one`
  const two = `${PREFIX}two`
  await page.goto('/expenses')
  const dialog = await openCategories(page)
  for (const name of [one, two]) {
    await dialog.getByLabel('New category').fill(name)
    await dialog.getByRole('button', { name: 'Add', exact: true }).click()
    await expect(dialog.getByRole('row').filter({ hasText: name })).toBeVisible()
  }
  await rowAction(page, one, 'Rename')
  const rename = page.getByRole('dialog', { name: `Rename ${one}` })
  // Only the part after the prefix changes case, so a regression still leaves a row the cleanup finds
  await rename.getByLabel('Name').fill(`${PREFIX}TWO`)
  await rename.getByRole('button', { name: 'Save' }).click()
  await expect(rename).toContainText('That name is there already.')
})

test('a removal refused because an expense came to use the name since the dialog opened writes nothing', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const name = `${PREFIX}late`
  const expense = `${PREFIX}late expense`
  await page.goto('/expenses')
  const dialog = await openCategories(page)
  await dialog.getByLabel('New category').fill(name)
  await dialog.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(dialog.getByRole('row').filter({ hasText: name })).toContainText('Unused')
  await rowAction(page, name, 'Remove')
  const remove = page.getByRole('dialog', { name: `Remove ${name}?` })
  await expect(remove).toContainText('No expense uses it.')

  // Meanwhile an expense is stored with that name (another person, or an import)
  await database()`insert into expenses (id, paid_by, name, vendor, cost_cents, date, category, created_at, updated_at)
    values (${crypto.randomUUID()}, 'Squarage', ${expense}, '', -100, now(), ${name}, now(), now())`

  // The statement runs with no target: nothing is written, and it says why
  await remove.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(remove).toContainText('Move its 1 expense first.')
  expect(await database()`select id from expense_categories where name = ${name}`).toHaveLength(1)
  const [stored] = await database()`select category from expenses where name = ${expense}`
  expect(stored.category).toBe(name)
})
