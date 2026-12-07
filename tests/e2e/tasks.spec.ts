import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import { neon } from '@neondatabase/serverless'
import type { SessionUser } from '@/auth/roles'
import { formatDay, todayInStudio } from '@/kit/days'
import { anchorDayOf, nextDueDay } from '@/tasks/repeat'
import { e2eDatabaseLabel } from '../../scripts/e2eDatabase'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Every task these specs make has a title starting "E2E ", and every one is deleted after each test, pass or
// fail, straight from the database (only the copy E2E_ALLOWED_DB_HOST names).
function database() {
  e2eDatabaseLabel(process.env.DATABASE_URL, process.env.E2E_ALLOWED_DB_HOST)
  return neon(process.env.DATABASE_URL!)
}
const cleanUp = () => database()`delete from tasks where title like 'E2E %'`

test.beforeAll(cleanUp)
test.afterEach(cleanUp)

/** The rows under one of the list's group labels. */
function group(page: Page, label: string) {
  return page.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: label, exact: true }) })
}

/** The page's errors, collected while it runs, so a test can say there were none. */
function errorsOf(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

for (const [who, user, title] of [
  ['an admin', admin, 'E2E task'],
  ['a creator', creator, 'E2E creator task'],
] as [string, SessionUser, string][]) {
  test(`${who} adds a task, makes it repeat monthly, checks it off, and un-completes it from Done`, async ({ page, context, baseURL }) => {
    await context.addCookies([await sessionCookie(user, baseURL)])
    const errors = errorsOf(page)
    const today = todayInStudio()
    const next = nextDueDay(today, 'monthly', anchorDayOf(today))

    await page.goto('/tasks')
    await expect(page.getByRole('heading', { level: 1, name: 'To-do' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)

    // One line and Enter: the line clears, the task lands under No date
    const line = page.getByLabel('New task')
    await line.fill(title)
    await line.press('Enter')
    await expect(line).toHaveValue('')
    await expect(group(page, 'No date').getByText(title, { exact: true })).toBeVisible()

    // Today's date and a monthly repeat, in the dialog
    await page.getByRole('button', { name: title, exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Task' })
    await dialog.getByLabel('Due').fill(today)
    await dialog.getByLabel('Repeat').selectOption('monthly')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()
    await expect(group(page, 'Today').getByText(title, { exact: true })).toBeVisible()

    // Checked off: gone from Today, and next month's copy is under Later
    await group(page, 'Today').getByRole('checkbox', { name: title }).click()
    await expect(group(page, 'Today')).toHaveCount(0)
    const later = group(page, 'Later').getByRole('row').filter({ hasText: title })
    await expect(later).toHaveCount(1)
    await expect(later).toContainText(formatDay(next, today))

    // Done: un-complete it, and the copy it made is gone
    await page.getByRole('link', { name: 'Done' }).click()
    await expect(page).toHaveURL(/\/tasks\/done$/)
    const done = page.getByRole('checkbox', { name: title })
    await expect(done).toHaveAttribute('aria-checked', 'true')
    await done.click()
    await expect(page.getByRole('checkbox', { name: title })).toHaveCount(0)

    await page.getByRole('link', { name: 'Open' }).click()
    await expect(group(page, 'Today').getByText(title, { exact: true })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: title })).toHaveCount(1)
    const rows = await database()`select due_day::text as due, completed_at from tasks where title = ${title}`
    expect(rows).toEqual([{ due: today, completed_at: null }])

    expect(errors).toEqual([])
  })
}

test('Mine shows only your tasks; Everyone shows the whole studio, in the address', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await database()`insert into tasks (id, title, owner_id) values (${randomUUID()}, 'E2E someone else', ${creator.id})`
  await page.goto('/tasks')
  await expect(page.getByRole('heading', { level: 1, name: 'To-do' })).toBeVisible()
  await expect(page.getByText('E2E someone else')).toHaveCount(0)
  await page.getByRole('button', { name: 'Everyone' }).click()
  await expect(page).toHaveURL(/\/tasks\?who=everyone$/)
  await expect(page.getByText('E2E someone else')).toBeVisible()
})

test('two completions at once make one successor', async ({ browser, baseURL }) => {
  const cookie = await sessionCookie(admin, baseURL)
  const contexts = await Promise.all([browser.newContext(), browser.newContext()])
  const pages = await Promise.all(
    contexts.map(async (context) => {
      await context.addCookies([cookie])
      return context.newPage()
    }),
  )
  const today = todayInStudio()
  for (let round = 1; round <= 3; round++) {
    const id = randomUUID()
    const title = `E2E race ${round}`
    await database()`insert into tasks (id, title, owner_id, due_day, repeat, repeat_anchor_day)
      values (${id}, ${title}, ${admin.id}, ${today}, 'monthly', ${anchorDayOf(today)})`
    await Promise.all(pages.map((page) => page.goto('/tasks')))
    const circles = pages.map((page) => page.getByRole('checkbox', { name: title }))
    await Promise.all(circles.map((circle) => expect(circle).toHaveCount(1)))
    await Promise.all(circles.map((circle) => circle.click()))
    // both pages settle on one copy under Later
    for (const page of pages) await expect(group(page, 'Later').getByRole('row').filter({ hasText: title })).toHaveCount(1)
    const successors = await database()`select id from tasks where repeat_of_id = ${id}`
    expect(successors).toHaveLength(1)
    const [original] = await database()`select completed_at from tasks where id = ${id}`
    expect(original.completed_at).not.toBeNull()
  }
  await Promise.all(contexts.map((context) => context.close()))
})
