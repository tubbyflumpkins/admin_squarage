import { expect, test, type Page } from '@playwright/test'
import { addDays, formatDay, todayInStudio } from '@/kit/days'
import { deleteProjectsNamed, deleteTasksTitled, e2eDatabase as database } from './database'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Every project this spec makes is named "E2E projects: …", and so is every task; both are deleted after
// each test, pass or fail, straight from the database (only the tests' own, which E2E_ALLOWED_DB_HOST names). Deleting a
// project takes its tasks and links with it; the tasks are deleted by title too, in case one lost its project.
const PREFIX = 'E2E projects: '
async function cleanUp() {
  await deleteProjectsNamed(PREFIX)
  await deleteTasksTitled(PREFIX)
}

test.beforeAll(cleanUp)
test.afterEach(cleanUp)

/** The page's errors, collected while it runs, so a test can say there were none. */
function errorsOf(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

test('a project: created, a dated task, a link, notes, marked done, then deleted with what it holds', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const name = `${PREFIX}project`
  const taskTitle = `${PREFIX}print price cards`
  const today = todayInStudio()
  const due = addDays(today, 3)

  // New project: one field, and on to its page
  await page.goto('/projects')
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible()
  await page.getByRole('button', { name: 'New project' }).click()
  const create = page.getByRole('dialog', { name: 'New project' })
  await create.getByLabel('Name').fill(name)
  await create.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/)
  const projectUrl = page.url()
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)

  // A task, added from the project's Add task (its project already set), then given a due day
  await page.getByRole('button', { name: 'Add task', exact: true }).click()
  const adding = page.getByRole('dialog', { name: 'New task' })
  await expect(adding.getByLabel('Project')).toHaveValue(/.+/)
  await adding.getByLabel('Title').fill(taskTitle)
  await adding.getByRole('button', { name: 'Save' }).click()
  await expect(adding).toBeHidden()
  await page.getByRole('button', { name: taskTitle, exact: true }).click()
  const taskDialog = page.getByRole('dialog', { name: 'Task' })
  await expect(taskDialog.getByLabel('Project')).toHaveValue(/.+/)
  await taskDialog.getByLabel('Due').fill(due)
  await taskDialog.getByRole('button', { name: 'Save' }).click()
  await expect(taskDialog).toBeHidden()
  // the header's line beneath the name: the next date
  await expect(page.locator('main header').getByText(formatDay(due, today), { exact: true })).toBeVisible()

  // On the Open page: a card, one link, with "1 to-do" and the task with its day
  await page.goto('/projects')
  const projectCard = page.locator('section').filter({ has: page.getByRole('heading', { level: 3, name, exact: true }) })
  await expect(projectCard).toContainText('1 to-do')
  await expect(projectCard).toContainText(taskTitle)
  await expect(projectCard).toContainText(formatDay(due, today))
  await expect(projectCard.getByRole('link')).toHaveCount(1)
  await projectCard.getByRole('link', { name }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()

  // A link: a refused address says so; a bare one is stored as https and opens in a new tab
  await page.getByRole('button', { name: 'Add link' }).click()
  const linkDialog = page.getByRole('dialog', { name: 'New link' })
  await linkDialog.getByLabel('Label').fill('Venue contract')
  await linkDialog.getByLabel('Address').fill('javascript:alert(1)')
  await linkDialog.getByRole('button', { name: 'Save' }).click()
  await expect(linkDialog.getByText('Use a web address that starts with http or https.')).toBeVisible()
  await linkDialog.getByLabel('Address').fill('example.com/venue')
  await linkDialog.getByRole('button', { name: 'Save' }).click()
  await expect(linkDialog).toBeHidden()
  const link = page.getByRole('link', { name: 'Venue contract' })
  await expect(link).toHaveAttribute('href', 'https://example.com/venue')
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')

  // Notes, saved, still there after a reload
  const notes = page.getByLabel('Notes')
  await notes.fill('Load-in is 8am.')
  const save = page.getByRole('button', { name: 'Save' })
  await save.click()
  // busy while it saves (and so disabled), then disabled because nothing is left to save
  await expect(save).not.toHaveAttribute('aria-busy', 'true')
  await expect(save).toBeDisabled()
  await expect.poll(async () => (await database()`select notes from projects where name = ${name}`)[0]?.notes).toBe('Load-in is 8am.')
  await page.reload()
  await expect(page.getByLabel('Notes')).toHaveValue('Load-in is 8am.')
  await expect(page.getByRole('link', { name: 'Venue contract' })).toBeVisible()

  // Marked done: off Open, on Done, and its task left as it was
  await page.getByRole('button', { name: 'Project actions' }).click()
  await page.getByRole('menuitem', { name: 'Mark done' }).click()
  await expect(page.getByText('Done', { exact: true })).toBeVisible()
  await page.goto('/projects')
  await expect(page.getByRole('heading', { level: 3, name, exact: true })).toHaveCount(0)
  await page.getByRole('link', { name: 'Done', exact: true }).click()
  await expect(page).toHaveURL(/\/projects\/done$/)
  await expect(page.getByRole('row').filter({ hasText: name })).toHaveCount(1)
  const [task] = await database()`select completed_at from tasks where title = ${taskTitle}`
  expect(task.completed_at).toBeNull()

  // Deleted: the dialog says what goes, and it all goes
  await page.goto(projectUrl)
  await page.getByRole('button', { name: 'Project actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete this project?' })
  await expect(confirm).toContainText('Its 1 task and 1 link go with it. Calendar events stay.')
  await confirm.getByRole('button', { name: 'Delete' }).click()
  await expect(page).toHaveURL(/\/projects$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible()
  expect(await database()`select id from projects where name = ${name}`).toEqual([])
  expect(await database()`select id from tasks where title = ${taskTitle}`).toEqual([])

  expect(errors).toEqual([])
})

test('a creator creates a project, adds a task to it and deletes it; an unknown project is not found', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(creator, baseURL)])
  const errors = errorsOf(page)
  const name = `${PREFIX}creator project`
  const taskTitle = `${PREFIX}creator task`

  await page.goto('/projects')
  await page.getByRole('button', { name: 'New project' }).click()
  const create = page.getByRole('dialog', { name: 'New project' })
  await create.getByLabel('Name').fill(name)
  await create.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()

  await page.getByRole('button', { name: 'Add task', exact: true }).click()
  const adding = page.getByRole('dialog', { name: 'New task' })
  await adding.getByLabel('Title').fill(taskTitle)
  await adding.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByRole('button', { name: taskTitle, exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Project actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete this project?' })
  await expect(confirm).toContainText('Its 1 task goes with it. Calendar events stay.')
  await confirm.getByRole('button', { name: 'Delete' }).click()
  await expect(page).toHaveURL(/\/projects$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible()
  expect(await database()`select id from projects where name = ${name}`).toEqual([])
  expect(await database()`select id from tasks where title = ${taskTitle}`).toEqual([])
  expect(errors).toEqual([])

  // The page streams in behind the loading line, so the answer is already 200: the page itself says it
  await page.goto('/projects/no-such-project')
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
})
