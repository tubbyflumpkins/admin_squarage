import { expect, test, type Page } from '@playwright/test'
import { parseMoney } from '@/kit/money'
import { deleteExpensesNamed, e2eDatabase as database } from './database'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// The tests' database is a branch of the copy: its expenses are the studio's real ones. Every expense this spec makes is named
// "E2E expenses: …" and deleted after each test, pass or fail; no other row is edited or deleted, and the spec
// adds no category or paid-by. Expectations are worked out from what the page showed before the spec's row.
const PREFIX = 'E2E expenses: '
const NAME = `${PREFIX}expense`
const cleanUp = () => deleteExpensesNamed(PREFIX)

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

/** A Stat's figure, in cents. */
async function stat(page: Page, label: 'Spent' | 'Money in'): Promise<number> {
  const text = await page.getByText(label, { exact: true }).locator('xpath=following-sibling::span[1]').innerText()
  const cents = parseMoney(text)
  if (cents === null) throw new Error(`${label} reads "${text}"`)
  return cents
}

const row = (page: Page) => page.getByRole('row').filter({ has: page.getByRole('button', { name: `${NAME}, Today`, exact: true }) })

test('an admin adds an expense, sees it and Spent change, edits the amount, makes it money in, and deletes it', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/expenses')
  await expect(page.getByRole('heading', { level: 1, name: 'Expenses' })).toBeVisible()
  const spent = await stat(page, 'Spent')
  const moneyIn = await stat(page, 'Money in')

  // Added for $12.50 today, money out
  await page.getByRole('button', { name: 'Add expense' }).click()
  let dialog = page.getByRole('dialog', { name: 'New expense' })
  await dialog.getByLabel('Name').fill(NAME)
  await dialog.getByLabel('Vendor').fill('Hardware store')
  await dialog.getByLabel('Category').selectOption({ index: 1 })
  await dialog.getByLabel('Paid by').selectOption({ index: 1 })
  await expect(dialog.getByRole('button', { name: 'Money out' })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByLabel('Amount').fill('12.50')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect(row(page)).toContainText('$12.50')
  await expect.poll(() => stat(page, 'Spent')).toBe(spent + 1250)
  const [stored] = await database()`select cost_cents, to_char(date, 'YYYY-MM-DD HH24:MI') as date from expenses where name = ${NAME}`
  expect(stored.cost_cents).toBe(-1250)
  expect(stored.date).toMatch(/ 12:00$/)

  // The amount changed: still money out
  await page.getByRole('button', { name: `${NAME}, Today`, exact: true }).click()
  dialog = page.getByRole('dialog', { name: NAME })
  await dialog.getByLabel('Amount').fill('20')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect(row(page)).toContainText('$20.00')
  await expect.poll(() => stat(page, 'Spent')).toBe(spent + 2000)

  // Switched to money in: a "+" on its row, Spent back where it was, Money in up by the amount
  await page.getByRole('button', { name: `${NAME}, Today`, exact: true }).click()
  dialog = page.getByRole('dialog', { name: NAME })
  await dialog.getByRole('button', { name: 'Money in' }).click()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect(row(page)).toContainText('Money in: +$20.00')
  await expect.poll(() => stat(page, 'Spent')).toBe(spent)
  await expect.poll(() => stat(page, 'Money in')).toBe(moneyIn + 2000)
  expect((await database()`select cost_cents from expenses where name = ${NAME}`)[0].cost_cents).toBe(2000)

  // Deleted from its row menu, which asks first
  await page.getByRole('button', { name: `Actions for ${NAME}` }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete this expense?' })
  await confirm.getByRole('button', { name: 'Delete' }).click()
  await expect(confirm).toBeHidden()
  await expect(row(page)).toHaveCount(0)
  await expect.poll(() => stat(page, 'Money in')).toBe(moneyIn)
  expect(await database()`select id from expenses where name = ${NAME}`).toEqual([])

  expect(errors).toEqual([])
})

test('the filter is in the address, so a reload keeps it', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/expenses')
  await page.getByLabel('Year').selectOption({ label: 'All years' })
  await expect(page).toHaveURL(/\/expenses\?year=all$/)
  await page.getByLabel('Month').selectOption({ label: 'March' })
  await expect(page).toHaveURL(/\/expenses\?year=all&month=3$/)
  await page.reload()
  await expect(page.getByLabel('Year')).toHaveValue('')
  await expect(page.getByLabel('Month')).toHaveValue('3')
})

test('a creator opening /expenses lands on Home', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(creator, baseURL)])
  await page.goto('/expenses')
  await expect(page).toHaveURL(`${baseURL}/`)
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
})

test('a creator opening Where the money goes lands on Home', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(creator, baseURL)])
  await page.goto('/expenses/breakdown')
  await expect(page).toHaveURL(`${baseURL}/`)
})

test('Where the money goes: a tab of Expenses, its period in the address, an expense this month counted in its category, and it reads at phone width', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/expenses')
  await page.getByRole('link', { name: 'Where the money goes' }).click()
  await expect(page).toHaveURL(/\/expenses\/breakdown$/)
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  await page.getByRole('link', { name: 'This month', exact: true }).click()
  await expect(page).toHaveURL(/\/expenses\/breakdown\?period=this-month$/)
  await expect(page.getByRole('link', { name: 'This month', exact: true })).toHaveAttribute('aria-current', 'page')
  const spent = await stat(page, 'Spent')

  // One expense today, money out, in the first category: Spent this month grows by it
  await page.goto('/expenses')
  await page.getByRole('button', { name: 'Add expense' }).click()
  const dialog = page.getByRole('dialog', { name: 'New expense' })
  await dialog.getByLabel('Name').fill(NAME)
  await dialog.getByLabel('Category').selectOption({ index: 1 })
  const category = await dialog.getByLabel('Category').locator('option:checked').innerText()
  await dialog.getByLabel('Paid by').selectOption({ index: 1 })
  await dialog.getByLabel('Amount').fill('12.50')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()

  await page.goto('/expenses/breakdown?period=this-month')
  await expect.poll(() => stat(page, 'Spent')).toBe(spent + 1250)
  const bars = page.getByRole('list', { name: /^Money out by category, / })
  await expect(bars.getByRole('listitem', { name: new RegExp(`^${category.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: \\$`) })).toHaveCount(1)
  await expect(page.getByRole('heading', { level: 3, name: 'By who paid' })).toBeVisible()

  // This year: month by month
  await page.goto('/expenses/breakdown')
  await expect(page.getByRole('heading', { level: 3, name: 'Month by month' })).toBeVisible()

  // At phone width the cards fit the screen (the office's bar is the shell's, desktop first, and not checked here)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/expenses/breakdown?period=all')
  for (const title of ['By category', 'By who paid', 'Year by year']) {
    const box = (await page.locator('section').filter({ has: page.getByRole('heading', { level: 3, name: title }) }).boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(390)
  }
  expect(errors).toEqual([])
})
