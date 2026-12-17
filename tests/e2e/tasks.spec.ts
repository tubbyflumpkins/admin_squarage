import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { SessionUser } from '@/auth/roles'
import { formatDay, todayInStudio } from '@/kit/days'
import { anchorDayOf, nextDueDay } from '@/tasks/repeat'
import { deleteTasksTitled, e2eDatabase as database } from './database'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Every task this spec makes has a title starting "E2E tasks: ", and every one is deleted after each test, pass
// or fail, straight from the database (only the tests' own, which E2E_ALLOWED_DB_HOST names). Other specs keep their own prefix.
const PREFIX = 'E2E tasks: '
const cleanUp = () => deleteTasksTitled(PREFIX)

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
  ['an admin', admin, `${PREFIX}task`],
  ['a creator', creator, `${PREFIX}creator task`],
] as [string, SessionUser, string][]) {
  test(`${who} adds a task, makes it repeat monthly, checks it off, and un-completes it from Done`, async ({ page, context, baseURL }) => {
    await context.addCookies([await sessionCookie(user, baseURL)])
    const errors = errorsOf(page)
    const today = todayInStudio()
    const next = nextDueDay(today, 'monthly', anchorDayOf(today))

    await page.goto('/tasks')
    await expect(page.getByRole('heading', { level: 1, name: 'To-do' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)

    // Add task: the dialog, empty but for the owner; the task lands under No date
    await page.getByRole('button', { name: 'Add task', exact: true }).click()
    const adding = page.getByRole('dialog', { name: 'New task' })
    await adding.getByLabel('Title').fill(title)
    await adding.getByRole('button', { name: 'Save' }).click()
    await expect(adding).toBeHidden()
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
    // the row leaves at once: wait for the reopen itself to land before opening the list, or the list is read before it
    await expect.poll(async () => (await database()`select completed_at from tasks where title = ${title} and repeat_of_id is null`)[0]?.completed_at).toBeNull()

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
  await database()`insert into tasks (id, title, owner_id) values (${randomUUID()}, ${`${PREFIX}someone else`}, ${creator.id})`
  await page.goto('/tasks')
  await expect(page.getByRole('heading', { level: 1, name: 'To-do' })).toBeVisible()
  await expect(page.getByText(`${PREFIX}someone else`)).toHaveCount(0)
  await page.getByRole('button', { name: 'Everyone' }).click()
  await expect(page).toHaveURL(/\/tasks\?who=everyone$/)
  await expect(page.getByText(`${PREFIX}someone else`)).toBeVisible()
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
  try {
    for (let round = 1; round <= 3; round++) {
      const id = randomUUID()
      const title = `${PREFIX}race ${round}`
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
  } finally {
    await Promise.all(contexts.map((context) => context.close()))
  }
})

test('a task reopened while its edited copy stays, then completed again, leaves one open copy', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const today = todayInStudio()
  const id = randomUUID()
  const title = `${PREFIX}again`
  await database()`insert into tasks (id, title, owner_id, due_day, repeat, repeat_anchor_day)
    values (${id}, ${title}, ${admin.id}, ${today}, 'monthly', ${anchorDayOf(today)})`
  const openCopyIds = async () => (await database()`select id from tasks where repeat_of_id = ${id} and completed_at is null`).map((row) => row.id as string)
  const completedAt = async () => (await database()`select completed_at from tasks where id = ${id}`)[0].completed_at

  await page.goto('/tasks')
  await group(page, 'Today').getByRole('checkbox', { name: title }).click()
  const copy = group(page, 'Later').getByRole('row').filter({ hasText: title })
  await expect(copy).toHaveCount(1)

  // the copy is edited, so reopening the task keeps it
  await copy.getByRole('button', { name: title }).click()
  const dialog = page.getByRole('dialog', { name: 'Task' })
  await dialog.getByLabel('Notes').fill('Edited')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  const editedCopy = await openCopyIds()
  expect(editedCopy).toHaveLength(1)

  await page.goto('/tasks/done')
  await page.getByRole('checkbox', { name: title }).click()
  await expect(page.getByRole('checkbox', { name: title })).toHaveCount(0)
  // the row leaves at once: wait for the reopen itself to land, then the open copy is the edited one, kept
  await expect.poll(completedAt).toBeNull()
  expect(await openCopyIds()).toEqual(editedCopy)

  // completed again: no second copy
  await page.goto('/tasks')
  await group(page, 'Today').getByRole('checkbox', { name: title }).click()
  // the row leaves at once: wait for the completion itself to land before counting
  await expect.poll(completedAt).not.toBeNull()
  expect(await openCopyIds()).toEqual(editedCopy)
  await expect(group(page, 'Later').getByRole('row').filter({ hasText: title })).toHaveCount(1)
})
