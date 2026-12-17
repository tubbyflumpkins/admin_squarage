import { expect, test, type Page } from '@playwright/test'
import { addDays, formatLongDay, formatMonth, todayInStudio } from '@/kit/days'
import { deleteEventsTitled, deleteProjectsNamed, deleteTasksTitled, e2eDatabase as database } from './database'
import { sessionCookie } from './session'
import { admin } from './users'

// Every event, project and task this spec makes is titled "E2E calendar: …", and all are deleted after each
// test, pass or fail, straight from the database (only the tests' own, which E2E_ALLOWED_DB_HOST names).
const PREFIX = 'E2E calendar: '
async function cleanUp() {
  await deleteEventsTitled(PREFIX)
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

const dayOn = (page: Page, day: string) => page.getByRole('group', { name: formatLongDay(day), exact: true })

test('an event: made for tomorrow at 2pm, seen in the month and the week, made weekly, given a project, deleted', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const title = `${PREFIX}event`
  const projectName = `${PREFIX}project`
  const taskTitle = `${PREFIX}project task`
  const tomorrow = addDays(todayInStudio(), 1)
  const projectId = crypto.randomUUID()
  await database()`insert into projects (id, name) values (${projectId}, ${projectName})`
  await database()`insert into tasks (id, title, project_id) values (${crypto.randomUUID()}, ${taskTitle}, ${projectId})`

  // New event, tomorrow from 2pm to 3pm
  await page.goto(`/calendar?day=${tomorrow}`)
  await expect(page.getByRole('heading', { level: 1, name: formatMonth(tomorrow) })).toBeVisible()
  await page.getByRole('button', { name: 'New event' }).click()
  const create = page.getByRole('dialog', { name: 'New event' })
  await create.getByLabel('Title').fill(title)
  await create.getByRole('switch', { name: 'All day' }).click()
  await create.getByLabel('Start day').fill(tomorrow)
  await create.getByLabel('Start time').fill('14:00')
  await create.getByLabel('End time').fill('15:00')
  await create.getByRole('button', { name: 'Save' }).click()
  await expect(create).toBeHidden()
  await expect(dayOn(page, tomorrow).getByRole('button', { name: `2pm ${title}` })).toBeVisible()

  // The week shows it too, and the address says so
  await page.getByRole('button', { name: 'Week', exact: true }).click()
  await expect(page).toHaveURL(/view=week/)
  await expect(dayOn(page, tomorrow).getByRole('button', { name: `2pm ${title}` })).toBeVisible()
  await page.reload()
  await expect(dayOn(page, tomorrow).getByRole('button', { name: `2pm ${title}` })).toBeVisible()

  // Weekly: next week has it as well
  await dayOn(page, tomorrow).getByRole('button', { name: `2pm ${title}` }).click()
  const edit = page.getByRole('dialog', { name: 'Event' })
  await edit.getByLabel('Repeat').selectOption({ label: 'Weekly' })
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await page.getByRole('link', { name: 'Next week' }).click()
  const nextWeek = addDays(tomorrow, 7)
  await expect(dayOn(page, nextWeek).getByRole('button', { name: `2pm ${title}` })).toBeVisible()

  // Given the project: its open task shows in the dialog, with a link to the project
  await dayOn(page, nextWeek).getByRole('button', { name: `2pm ${title}` }).click()
  await expect(edit.getByText('This changes every repeat.')).toBeVisible()
  await edit.getByLabel('Project').selectOption({ label: projectName })
  await expect(edit.getByText(taskTitle)).toBeVisible()
  await expect(edit.getByRole('link', { name: 'Open the project' })).toHaveAttribute('href', `/projects/${projectId}`)
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()

  // The project's next date is the event's (its task has no due day), on its card (Coming up) and on its page, which
  // lists the event once, its row opening it on the calendar
  await page.goto('/projects')
  const projectCard = page.locator('section').filter({ has: page.getByRole('heading', { level: 3, name: projectName, exact: true }) })
  await expect(projectCard).toContainText('Coming up')
  await expect(projectCard).toContainText('Tomorrow, 2pm')
  await page.goto(`/projects/${projectId}`)
  await expect(page.getByRole('heading', { level: 1, name: projectName })).toBeVisible()
  await expect(page.locator('main header').getByText('Tomorrow', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: title }).click()
  const opened = page.getByRole('dialog', { name: 'Event' })
  await expect(opened.getByLabel('Title')).toHaveValue(title)
  await expect(opened.getByText(taskTitle)).toBeVisible()

  // Deleted, every repeat of it
  await opened.getByRole('button', { name: 'Delete' }).click()
  await opened.getByRole('button', { name: 'Delete for good?' }).click()
  await expect(opened).toBeHidden()
  await expect.poll(async () => (await database()`select id from events where title = ${title}`).length).toBe(0)
  await page.goto(`/calendar?view=week&day=${tomorrow}`)
  await expect(dayOn(page, tomorrow)).toBeVisible()
  await expect(page.getByRole('button', { name: `2pm ${title}` })).toHaveCount(0)

  expect(errors).toEqual([])
})

test('a task with a due day shows on its day, quietly, and opens the task', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const taskTitle = `${PREFIX}send the proofs`
  const tomorrow = addDays(todayInStudio(), 1)
  await database()`insert into tasks (id, title, due_day) values (${crypto.randomUUID()}, ${taskTitle}, ${tomorrow})`

  await page.goto(`/calendar?day=${tomorrow}`)
  const line = dayOn(page, tomorrow).getByRole('button', { name: taskTitle })
  await expect(line).toBeVisible()
  await line.click()
  const dialog = page.getByRole('dialog', { name: 'Task' })
  await expect(dialog.getByLabel('Title')).toHaveValue(taskTitle)
  await expect(dialog.getByLabel('Due')).toHaveValue(tomorrow)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()

  // An empty day opens a new all-day event on it; a bad address falls back to today's month
  await page.getByRole('button', { name: `Select ${formatLongDay(tomorrow)}` }).click()
  const create = page.getByRole('dialog', { name: 'New event' })
  await expect(create.getByLabel('Start day')).toHaveValue(tomorrow)
  await expect(create.getByRole('switch', { name: 'All day' })).toHaveAttribute('aria-checked', 'true')
  await create.getByRole('button', { name: 'Cancel' }).click()
  await page.goto('/calendar?view=year&day=2026-02-30')
  await expect(page.getByRole('heading', { level: 1, name: formatMonth(todayInStudio()) })).toBeVisible()

  expect(errors).toEqual([])
})
