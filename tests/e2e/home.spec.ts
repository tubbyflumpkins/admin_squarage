import { randomUUID } from 'node:crypto'
import { expect, test, type Page } from '@playwright/test'
import type { SessionUser } from '@/auth/roles'
import { todayInStudio } from '@/kit/days'
import { deleteEventsTitled, deleteNotesTitled, deleteQuickLinksNamed, deleteTasksTitled, e2eDatabase as database } from './database'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Every row this spec makes (links, notes, tasks, an event) starts "E2E home: " and is deleted after each test,
// pass or fail. The tests' database, a branch of the copy, holds the studio's real quick links and notes: this spec never edits, moves or deletes
// one it did not make, and checks that the real links keep their order.
const PREFIX = 'E2E home: '
async function cleanUp() {
  await Promise.all([deleteQuickLinksNamed(PREFIX), deleteNotesTitled(PREFIX), deleteTasksTitled(PREFIX), deleteEventsTitled(PREFIX)])
}

test.beforeAll(cleanUp)
test.afterEach(cleanUp)

const CARDS = ['Quick links', 'This week', 'Notes']

/** A card on the page, by its title. */
function card(page: Page, title: string | RegExp) {
  return page.locator('section').filter({ has: page.getByRole('heading', { level: 3, name: title }) })
}

/**
 * The page's errors, collected while it runs, so a test can say there were none. A quick link's stored icon on
 * another site that answers 404 (the real links have one) is that site's, not the page's: LinkIcon shows the
 * letter instead, so its "Failed to load resource" is left out.
 */
function errorsOf(page: Page): string[] {
  const errors: string[] = []
  const own = `${new URL(test.info().project.use.baseURL!).origin}/`
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const from = message.location().url
    if (message.text().startsWith('Failed to load resource') && from && !from.startsWith(own)) return
    errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

async function signIn(page: Page, user: SessionUser, baseURL: string | undefined) {
  await page.context().addCookies([await sessionCookie(user, baseURL)])
}

/** The ids of the links that are not this spec's, in the order the database holds them. */
async function realLinkOrder(): Promise<string[]> {
  const rows = await database()`select id from quick_links where left(name, length(${PREFIX})) <> ${PREFIX} order by order_index, created_at, id`
  return rows.map((row) => row.id as string)
}

for (const [who, user] of [
  ['an admin', admin],
  ['a creator', creator],
] as [string, SessionUser][]) {
  test(`${who} sees Home: one h1 and the four cards, the to-do largest`, async ({ page, baseURL }) => {
    await signIn(page, user, baseURL)
    const errors = errorsOf(page)
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
    const todo = card(page, 'My to-do')
    await expect(todo.getByRole('link', { name: 'My to-do' })).toHaveAttribute('href', '/tasks')
    for (const title of CARDS) await expect(card(page, title)).toBeVisible()
    await expect(card(page, 'This week').getByRole('link', { name: 'This week' })).toHaveAttribute('href', '/calendar')
    const widths = await Promise.all([todo, ...CARDS.map((title) => card(page, title))].map(async (c) => (await c.boundingBox())!.width))
    for (const width of widths.slice(1)) expect(widths[0]).toBeGreaterThan(width * 1.8)
    // The side column: Quick links first, This week below where Quick links was, Notes last
    const tops = await Promise.all(CARDS.map(async (title) => (await card(page, title).boundingBox())!.y))
    expect(tops).toEqual([...tops].sort((a, b) => a - b))
    expect(errors).toEqual([])
  })
}

test('a task added on Home shows on /tasks; Everyone is in the address', async ({ page, baseURL }) => {
  await signIn(page, creator, baseURL)
  const errors = errorsOf(page)
  const title = `${PREFIX}task`
  await page.goto('/')
  const todo = card(page, 'My to-do')
  await expect(todo.getByLabel('New task')).toHaveCount(0)
  await todo.getByRole('button', { name: 'Add task', exact: true }).click()
  const adding = page.getByRole('dialog', { name: 'New task' })
  await expect(adding.getByLabel('Owner')).not.toHaveValue('')
  await adding.getByLabel('Title').fill(title)
  await adding.getByLabel('Due').fill(todayInStudio())
  await adding.getByRole('button', { name: 'Save' }).click()
  await expect(adding).toBeHidden()
  // Under Today, marked for a moment
  const today = todo.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: 'Today', exact: true }) })
  await expect(today.getByText(title, { exact: true })).toBeVisible()
  await expect(todo.locator('[data-marked]')).toContainText(title)
  await expect(todo.locator('[data-marked]')).toHaveCount(0, { timeout: 8000 })

  await page.getByRole('button', { name: 'Everyone' }).click()
  await expect(page).toHaveURL(/\/\?who=everyone$/)
  await expect(card(page, 'Everyone’s to-do').getByText(title, { exact: true })).toBeVisible()

  await page.goto('/tasks')
  await expect(page.getByText(title, { exact: true })).toBeVisible()
  expect(errors).toEqual([])
})

test('This week shows an event today, under Today, opening it on the calendar', async ({ page, baseURL }) => {
  await signIn(page, creator, baseURL)
  const today = todayInStudio()
  const id = randomUUID()
  const title = `${PREFIX}event`
  await database()`insert into events (id, title, start_day, end_day, start_time, end_time) values (${id}, ${title}, ${today}, ${today}, '09:30', '10:00')`
  await page.goto('/')
  const week = card(page, 'This week')
  const todayGroup = week.getByRole('rowgroup').filter({ has: page.getByRole('heading', { level: 4, name: 'Today', exact: true }) })
  const row = todayGroup.getByRole('row').filter({ hasText: title })
  await expect(row).toContainText('9:30am')
  await expect(row.getByRole('link', { name: title })).toHaveAttribute('href', `/calendar?view=week&day=${today}&event=${id}`)
})

/** A one-pixel PNG: the favicon service's answer in the browser tests, which never call an outside service. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const iconFor = (site: string) => `https://www.google.com/s2/favicons?domain=${site}&sz=64`

test('a link is added as a tile with its site icon, edited, moved earlier, and removed; the real links keep their order', async ({ page, baseURL }) => {
  await signIn(page, admin, baseURL)
  await page.route('https://www.google.com/s2/favicons**', (route) => route.fulfill({ contentType: 'image/png', body: PIXEL }))
  const errors = errorsOf(page)
  const name = `${PREFIX}link`
  const before = await realLinkOrder()
  await page.goto('/')
  const links = card(page, 'Quick links')

  await links.getByRole('button', { name: 'Add link' }).click()
  const dialog = page.getByRole('dialog', { name: 'New link' })
  await dialog.getByLabel('Name').fill(name)
  await dialog.getByLabel('Address').fill('javascript:alert(1)')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByText('Use a web address that starts with http or https.')).toBeVisible()
  await dialog.getByLabel('Address').fill('example.com/e2e?from=home')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()

  // Last, a tile named by the link's name with no words on it, opening its address in a new tab, its site's icon in it
  const names = () => links.getByRole('link').evaluateAll((tiles) => tiles.map((tile) => tile.getAttribute('aria-label') ?? ''))
  const tile = links.getByRole('link', { name, exact: true })
  await expect(tile).toHaveAttribute('href', 'https://example.com/e2e?from=home')
  await expect(tile).toHaveAttribute('target', '_blank')
  await expect(tile).toHaveAttribute('rel', 'noopener noreferrer')
  await expect(tile).toHaveText('')
  await expect(tile.locator('img')).toHaveAttribute('src', iconFor('example.com'))
  expect((await names()).at(-1)).toBe(name)
  const storedIcon = async () => (await database()`select favicon_url from quick_links where name = ${name}`)[0]?.favicon_url
  expect(await storedIcon()).toBe(iconFor('example.com'))

  // Its name shows as a tooltip on hover
  const tooltip = links.getByText(name, { exact: true })
  await expect(tooltip).toBeHidden()
  await tile.hover()
  await expect(tooltip).toBeVisible()

  // Edited onto another site, it takes that site's icon
  await links.getByRole('button', { name: `Link actions: ${name}` }).click()
  await page.getByRole('menuitem', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: 'Link' })
  await edit.getByLabel('Address').fill('https://example.org/e2e')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await expect(tile).toHaveAttribute('href', 'https://example.org/e2e')
  await expect(tile.locator('img')).toHaveAttribute('src', iconFor('example.org'))
  expect(await storedIcon()).toBe(iconFor('example.org'))

  await links.getByRole('button', { name: `Link actions: ${name}` }).click()
  await expect(page.getByRole('menuitem', { name: 'Move earlier' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Move later' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Move earlier' }).click()
  await expect.poll(async () => (await names()).at(-2)).toBe(name)

  await links.getByRole('button', { name: `Link actions: ${name}` }).click()
  await expect(page.getByRole('menuitem', { name: 'Move later' })).toBeVisible()
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  // Remove asks first: the list is everyone's
  const confirm = page.getByRole('dialog', { name: 'Remove this link?' })
  await expect(confirm).toContainText(name)
  await confirm.getByRole('button', { name: 'Remove' }).click()
  await expect(confirm).toBeHidden()
  await expect(links.getByRole('link', { name, exact: true })).toHaveCount(0)
  await expect.poll(async () => (await database()`select count(*)::int as n from quick_links where left(name, length(${PREFIX})) = ${PREFIX}`)[0].n).toBe(0)
  expect(await realLinkOrder()).toEqual(before)
  expect(errors).toEqual([])
})

/** Adds a spec link last, straight in the tests' database, with no icon (so no outside service is asked). */
async function addSpecLink(name: string) {
  await database()`
    insert into quick_links (id, name, url, favicon_url, order_index, created_at, updated_at)
    values (${randomUUID()}, ${name}, 'https://example.com/e2e', null, (select coalesce(max(order_index), -1) + 1 from quick_links), now(), now())
  `
}

test('a quick link whose icon is on an outside host never holds the page: load fires at once, and the test browser never reaches an outside host', async ({ page, baseURL }) => {
  await signIn(page, admin, baseURL)
  const name = `${PREFIX}outside icon`
  await database()`
    insert into quick_links (id, name, url, favicon_url, order_index, created_at, updated_at)
    values (${randomUUID()}, ${name}, 'https://example.com/e2e', 'https://icons.example.com/e2e.png', (select coalesce(max(order_index), -1) + 1 from quick_links), now(), now())
  `
  // load fires within a few seconds, whatever the outside host does
  await page.goto('/', { waitUntil: 'load', timeout: 8_000 })
  const tile = card(page, 'Quick links').getByRole('link', { name, exact: true })
  await expect(tile.locator('img, [aria-hidden="true"]').first()).toBeVisible()
  // The config's proxy: a request to any host but this machine fails (no-cors, so a reached host would answer, opaque)
  expect(await page.evaluate(() => fetch('https://example.com/', { mode: 'no-cors' }).then(() => 'reached', () => 'blocked'))).toBe('blocked')
})

for (const width of [1440, 1024]) {
  test(`at ${width} wide, a long name's tooltip on the last tile of a row never widens the page, on hover or focus`, async ({ page, baseURL }) => {
    await signIn(page, admin, baseURL)
    await page.setViewportSize({ width, height: 900 })
    await page.goto('/')
    const links = card(page, 'Quick links')
    // Fill the row with spec links so the long one is the last tile of a row
    const tiles = links.getByRole('listitem')
    await expect(tiles.first()).toBeVisible()
    const tops = await tiles.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().top)))
    const columns = tops.filter((top) => top === tops[0]).length
    const fillers = (columns - ((tops.length + 1) % columns)) % columns
    for (let i = 0; i < fillers; i++) await addSpecLink(`${PREFIX}filler ${i}`)
    const name = `${PREFIX}${'a long quick link name '.repeat(3)}`.slice(0, 60)
    expect(name).toHaveLength(60)
    await addSpecLink(name)
    await page.reload()

    const tile = links.getByRole('link', { name, exact: true })
    await expect(tile).toBeVisible()
    const rights = await tiles.evaluateAll((items) => items.map((item) => Math.round(item.getBoundingClientRect().right)))
    expect(Math.round((await tile.boundingBox())!.x + 48)).toBe(Math.max(...rights))
    const tooltip = links.getByText(name, { exact: true })
    const fits = () => page.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth)

    await tile.hover()
    await expect(tooltip).toBeVisible()
    expect(await fits()).toBe(true)

    // By keyboard: back from the tile's own menu button
    await page.mouse.move(0, 0)
    await expect(tooltip).toBeHidden()
    await links.getByRole('button', { name: `Link actions: ${name}` }).focus()
    await page.keyboard.press('Shift+Tab')
    await expect(tile).toBeFocused()
    await expect(tooltip).toBeVisible()
    expect(await fits()).toBe(true)
  })
}

test('a note is written, read back after a reload, and deleted', async ({ page, baseURL }) => {
  await signIn(page, creator, baseURL)
  const errors = errorsOf(page)
  const title = `${PREFIX}note`
  await page.goto('/')
  const notes = card(page, 'Notes')

  await notes.getByRole('button', { name: 'New note' }).click()
  const fresh = page.getByRole('dialog', { name: 'New note' })
  await fresh.getByLabel('Title').fill(title)
  await fresh.getByLabel('Note').fill('Booth 12.\nLoad-in at 8.')
  await fresh.getByRole('button', { name: 'Save' }).click()
  await expect(fresh).toBeHidden()

  await page.reload()
  await card(page, 'Notes').getByRole('button', { name: title, exact: true }).click()
  const open = page.getByRole('dialog', { name: title, exact: true })
  await expect(open.getByLabel('Title')).toHaveValue(title)
  await expect(open.getByLabel('Note')).toHaveValue('Booth 12.\nLoad-in at 8.')
  const rows = await database()`select user_id from notes where title = ${title}`
  expect(rows).toEqual([{ user_id: creator.id }])

  await open.getByRole('button', { name: 'Delete' }).click()
  await open.getByRole('button', { name: 'Delete for good?' }).click()
  await expect(open).toBeHidden()
  await expect(card(page, 'Notes').getByRole('button', { name: title, exact: true })).toHaveCount(0)
  expect(await database()`select id from notes where title = ${title}`).toEqual([])
  expect(errors).toEqual([])
})

test("a person sees their own notes and the ownerless ones, never another person's; saving an ownerless one keeps it ownerless", async ({ page, baseURL }) => {
  const theirs = `${PREFIX}admin's private note`
  const shared = `${PREFIX}ownerless note`
  const sharedId = randomUUID()
  await database()`insert into notes (id, user_id, title, content) values (${randomUUID()}, ${admin.id}, ${theirs}, 'Private.')`
  await database()`insert into notes (id, user_id, title, content) values (${sharedId}, null, ${shared}, 'For anyone.')`

  await signIn(page, creator, baseURL)
  await page.goto('/')
  const notes = card(page, 'Notes')
  await expect(notes.getByRole('button', { name: shared, exact: true })).toBeVisible()
  await expect(notes.getByRole('button', { name: theirs, exact: true })).toHaveCount(0)

  await notes.getByRole('button', { name: shared, exact: true }).click()
  const open = page.getByRole('dialog', { name: shared, exact: true })
  await open.getByLabel('Note').fill('For anyone. Edited.')
  await open.getByRole('button', { name: 'Save' }).click()
  await expect(open).toBeHidden()
  expect(await database()`select user_id, content from notes where id = ${sharedId}`).toEqual([{ user_id: null, content: 'For anyone. Edited.' }])

  // The owner sees their own
  await page.context().clearCookies()
  await signIn(page, admin, baseURL)
  await page.goto('/')
  await expect(card(page, 'Notes').getByRole('button', { name: theirs, exact: true })).toBeVisible()
})
