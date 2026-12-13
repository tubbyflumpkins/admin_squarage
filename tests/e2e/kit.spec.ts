import { expect, test, type Locator } from '@playwright/test'
import { sessionCookie } from './session'
import { admin } from './users'

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
})

/** The kit page, once it has streamed in: the office's loading.tsx shows first, so wait for the page's h1. */
async function openKit(page: import('@playwright/test').Page) {
  await page.goto('/kit')
  await expect(page.getByRole('heading', { level: 1, name: 'Kit' })).toBeVisible()
}

/**
 * True when what the page shows across the element's box belongs to the element: a 7 by 7 grid of points,
 * kept 16px from the sides and 3px from the top and bottom, so rounded corners are not sampled.
 */
async function fullyShown(el: Locator): Promise<boolean> {
  return el.evaluate((node) => {
    const r = node.getBoundingClientRect()
    const steps = [0, 1, 2, 3, 4, 5, 6].map((i) => i / 6)
    const xs = steps.map((t) => r.left + 16 + t * (r.width - 32))
    const ys = steps.map((t) => r.top + 3 + t * (r.height - 6))
    return xs.every((x) =>
      ys.every((y) => {
        const hit = document.elementFromPoint(x, y)
        return hit !== null && node.contains(hit)
      }),
    )
  })
}

test('a row menu in a list opens whole, not clipped by its cell or covered by the rows below', async ({ page }) => {
  await openKit(page)
  const trigger = page.getByRole('button', { name: 'Actions: File sales tax' }).first()
  await trigger.scrollIntoViewIfNeeded()
  await trigger.click()
  const panel = page.getByRole('menu', { name: 'Actions: File sales tax' }).locator('xpath=..')
  await expect(panel).toBeVisible()
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  expect(await fullyShown(panel)).toBe(true)
})

test("a link tile's menu opens whole, over the tiles after it", async ({ page }) => {
  // The tiles' icons come from an outside service: answered here with nothing
  await page.route('https://www.google.com/s2/favicons**', (route) => route.fulfill({ contentType: 'image/png', body: '' }))
  await openKit(page)
  const tile = page.getByRole('link', { name: 'Squarage.com', exact: true })
  await tile.scrollIntoViewIfNeeded()
  await tile.hover()
  await page.getByRole('button', { name: 'Tile actions: Squarage.com' }).click()
  const panel = page.getByRole('menu', { name: 'Tile actions: Squarage.com' }).locator('xpath=..')
  await expect(panel).toBeVisible()
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  expect(await fullyShown(panel)).toBe(true)
})

test('a dialog taller than the screen keeps its buttons on screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await openKit(page)
  await page.getByRole('button', { name: 'Long form' }).click()
  const dialog = page.getByRole('dialog', { name: 'New customer' })
  await expect(dialog).toBeVisible()
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  for (const name of ['Cancel', 'Add customer']) {
    const box = (await dialog.getByRole('button', { name }).boundingBox())!
    expect(box.y).toBeGreaterThanOrEqual(0)
    expect(box.y + box.height).toBeLessThanOrEqual(720)
  }
  expect(await fullyShown(dialog.getByRole('button', { name: 'Add customer' }))).toBe(true)
})

/** The List inside the demo part with this name. */
const listIn = (page: import('@playwright/test').Page, name: string) =>
  page.locator('section', { has: page.getByRole('heading', { level: 2, name, exact: true }) }).locator('[data-list-grid]')

test('a grouped list lines its columns up across every row and group', async ({ page }) => {
  await openKit(page)
  const grid = listIn(page, 'List, grouped')
  const lefts = await grid.locator('[data-list-cell]').evaluateAll((cells) =>
    cells.map((c) => [c.getAttribute('data-list-cell'), Math.round(c.getBoundingClientRect().left * 10) / 10] as const),
  )
  const byKey = new Map<string, Set<number>>()
  for (const [key, left] of lefts) byKey.set(key!, (byKey.get(key!) ?? new Set()).add(left))
  expect([...byKey.keys()]).toEqual(['title', 'owner', 'due'])
  expect(lefts.length).toBe(7 * 3)
  for (const [key, set] of byKey) expect({ key, lefts: [...set] }).toEqual({ key, lefts: [[...set][0]] })
})

test('a fixed-width last column gets its whole width', async ({ page }) => {
  await openKit(page)
  const widths = await listIn(page, 'List, a fixed last column').locator('[data-list-cell="total"]').evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().width))
  expect(widths).toHaveLength(4)
  for (const w of widths) expect(w).toBeCloseTo(120, 0)
})

/** The demo part with this name. */
const part = (page: import('@playwright/test').Page, name: string) =>
  page.locator('section', { has: page.getByRole('heading', { level: 2, name, exact: true }) }).first()

test('buttons: one height per size across the variants, and a busy one keeps its width and cannot be pressed', async ({ page }) => {
  await openKit(page)
  const buttons = part(page, 'Button')
  // Every button in the part, disabled, busy and link-drawn ones included
  const sizes = await buttons.locator('button, a').evaluateAll((els) =>
    els.map((el) => ({ small: el.className.includes('h-8'), height: el.getBoundingClientRect().height })),
  )
  expect(sizes.filter((b) => !b.small).length).toBeGreaterThan(9)
  expect(sizes.filter((b) => b.small).length).toBeGreaterThan(6)
  for (const b of sizes) expect(b.height).toBe(b.small ? 32 : 38)
  const idle = buttons.getByRole('button', { name: 'Save', exact: true }).first()
  const busy = buttons.locator('button[aria-busy="true"]', { hasText: 'Save' })
  await expect(busy).toBeDisabled()
  await expect(busy).toHaveAccessibleName('Save')
  expect((await busy.boundingBox())!.width).toBeCloseTo((await idle.boundingBox())!.width, 0)
})

test('icon buttons are named, round and 38px, the height of a Button', async ({ page }) => {
  await openKit(page)
  const icons = part(page, 'Icon button')
  for (const name of ['Previous week', 'Next week', 'Add an event', 'Close', 'More']) {
    const box = (await icons.getByRole('button', { name }).boundingBox())!
    expect([box.width, box.height]).toEqual([38, 38])
  }
  await expect(icons.getByRole('link', { name: 'Back to the kit' })).toHaveAttribute('href', '/kit')
  await expect(icons.getByRole('button', { name: 'Add, disabled' })).toBeDisabled()
})

test('notices, the divider and loading show', async ({ page }) => {
  await openKit(page)
  await expect(part(page, 'Notice').getByRole('alert')).toHaveText('That did not save. Try again.')
  await expect(part(page, 'Notice').getByText('Saved.')).toBeVisible()
  await expect(part(page, 'Divider').getByRole('separator')).toBeVisible()
  await expect(part(page, 'Loading').getByRole('status')).toHaveText(['Loading', 'Loading the week'])
})

test('the time and number fields take what is typed', async ({ page }) => {
  await openKit(page)
  const starts = part(page, 'Time field').getByLabel('Starts')
  await starts.fill('09:45')
  await expect(starts).toHaveValue('09:45')
  const count = part(page, 'Number field').getByLabel('Count')
  await count.fill('7')
  await expect(count).toHaveValue('7')
  await count.fill('2.5')
  expect(await count.evaluate((el: HTMLInputElement) => el.validity.customError)).toBe(true)
  await count.fill('8')
  expect(await count.evaluate((el: HTMLInputElement) => el.validity.valid)).toBe(true)
  const repeat = part(page, 'Number field').getByLabel('Repeat every')
  await expect(repeat).toHaveAccessibleDescription('weeks')
  await expect(part(page, 'Disabled').getByLabel('Disabled time')).toBeDisabled()
  await expect(part(page, 'Disabled').getByLabel('Disabled number')).toBeDisabled()
})

test('a list row that selects: anywhere on the row, or Enter; its check circle does not select it', async ({ page }) => {
  await openKit(page)
  const demo = part(page, 'List, rows that select')
  const row = demo.getByRole('row').filter({ hasText: 'Order walnut for the Tiled run' })
  // The row's button stretches over every cell, so a press on the due date, far from the title, lands on it
  await row.scrollIntoViewIfNeeded()
  const due = (await row.locator('[data-list-cell="due"]').boundingBox())!
  await page.mouse.click(due.x + due.width / 2, due.y + due.height / 2)
  await expect(demo.getByText('Selected: Order walnut for the Tiled run')).toBeVisible()
  await demo.getByRole('button', { name: /^Print price cards/ }).focus()
  await page.keyboard.press('Enter')
  await expect(demo.getByText('Selected: Print price cards')).toBeVisible()
  await demo.getByRole('checkbox', { name: 'Done: Photograph the new shelf' }).click()
  await expect(demo.getByRole('checkbox', { name: 'Done: Photograph the new shelf' })).toBeChecked()
  await expect(demo.getByText('Selected: Print price cards')).toBeVisible()
})

test('a dialog stays open when a press crosses its edge either way', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await openKit(page)
  await page.getByRole('button', { name: 'Long form' }).click()
  const dialog = page.getByRole('dialog', { name: 'New customer' })
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  const box = (await dialog.boundingBox())!
  const inside = { x: box.x + box.width / 2, y: box.y + 40 }
  const outside = { x: 20, y: 20 }
  // Starts inside, let go on the backdrop
  await page.mouse.move(inside.x, inside.y)
  await page.mouse.down()
  await page.mouse.move(outside.x, outside.y, { steps: 5 })
  await page.mouse.up()
  await expect(dialog).toBeVisible()
  // Starts on the backdrop, let go inside
  await page.mouse.move(outside.x, outside.y)
  await page.mouse.down()
  await page.mouse.move(inside.x, inside.y, { steps: 5 })
  await page.mouse.up()
  await expect(dialog).toBeVisible()
  // A plain press on the backdrop closes it
  await page.mouse.click(outside.x, outside.y)
  await expect(dialog).toBeHidden()
})

test('the bar chart: twelve months of two bars fit the page at desktop width, and a month shows its values on hover and on focus', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 })
  await openKit(page)
  const chart = page.getByRole('figure', { name: 'Revenue and expenses by month, 2025' })
  await chart.scrollIntoViewIfNeeded()
  await expect(chart.getByRole('group')).toHaveCount(12)
  // nothing scrolls sideways: not the page, not the chart
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  expect(await chart.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  const december = chart.getByRole('group', { name: 'Dec' })
  const box = (await december.boundingBox())!
  const chartBox = (await chart.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(chartBox.x + chartBox.width + 0.5)
  // each bar is named with its value; a month's panel is hidden until hovered or focused
  await expect(chart.getByRole('img', { name: 'Revenue, Mar: $375' })).toBeAttached()
  const panel = (group: Locator) => group.locator('[data-values]')
  await expect(panel(december)).toBeHidden()
  await december.hover()
  await expect(panel(december)).toBeVisible()
  await expect(panel(december)).toContainText('Revenue$550')
  const march = chart.getByRole('group', { name: 'Mar' })
  // from February to March by the keyboard, the mouse away
  await page.mouse.move(0, 0)
  await chart.getByRole('group', { name: 'Feb' }).focus()
  await page.keyboard.press('Tab')
  await expect(march).toBeFocused()
  await expect(panel(march)).toBeVisible()
  await expect(panel(march)).toContainText('Expenses$612')
})
