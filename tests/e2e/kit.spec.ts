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

test('photos: a loaded one fills its box, a missing or failed one is the quiet box, and a media card is one link', async ({ page }) => {
  await openKit(page)
  const photos = part(page, 'Photo')
  await photos.scrollIntoViewIfNeeded()
  // The failed address leaves its img; the three that load stay, each drawn
  await expect(photos.locator('img')).toHaveCount(3)
  for (const img of await photos.locator('img').all()) {
    await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true)
  }
  for (const name of ['No photo yet', 'A photo that fails to load']) {
    const box = photos.getByRole('img', { name })
    await expect(box).toBeVisible()
    expect(await box.evaluate((el) => el.tagName)).toBe('SPAN')
  }
  // the portrait box is 4:5
  const portrait = (await photos.getByRole('img', { name: 'A chair, portrait' }).boundingBox())!
  expect(portrait.height / portrait.width).toBeCloseTo(1.25, 1)

  const cards = part(page, 'Media card')
  await expect(cards.getByRole('link')).toHaveCount(4)
  const stool = cards.getByRole('link', { name: 'Mateo stool', exact: true })
  await expect(stool).toHaveAccessibleDescription('$380')
  await expect(stool.getByText('Off the website')).toBeVisible()
  await expect(cards.getByRole('link', { name: 'Holly table', exact: true }).locator('img')).toHaveCount(0)
})

test('a pick grid: a click picks, the arrows move between tiles and rows, Space and Enter pick, Tab reaches every tile', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openKit(page)
  const demo = part(page, 'Pick grid')
  const grid = demo.getByRole('group', { name: 'Labs designs' })
  await grid.scrollIntoViewIfNeeded()
  const tiles = grid.getByRole('button')
  await expect(tiles).toHaveCount(7)
  await tiles.nth(2).click()
  await expect(tiles.nth(2)).toHaveAttribute('aria-pressed', 'true')
  await expect(demo.getByText('Picked: Bar stool')).toBeVisible()

  // Rows as drawn: the tile under the second is the first of the next row's tiles nearest across
  const rects = await tiles.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ top: r.top, mid: r.left + r.width / 2 })))
  const secondRow = rects.filter((r) => r.top > rects[0].top + 1)
  expect(secondRow.length).toBeGreaterThan(0)
  const below = rects.indexOf(secondRow.reduce((best, r) => (Math.abs(r.mid - rects[1].mid) < Math.abs(best.mid - rects[1].mid) ? r : best)))

  await tiles.nth(1).focus()
  await page.keyboard.press('ArrowRight')
  await expect(tiles.nth(2)).toBeFocused()
  await page.keyboard.press('ArrowLeft')
  await expect(tiles.nth(1)).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(tiles.nth(below)).toBeFocused()
  await page.keyboard.press('ArrowUp')
  await expect(tiles.nth(1)).toBeFocused()
  // moving never picks
  await expect(tiles.nth(2)).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Space')
  await expect(tiles.nth(1)).toHaveAttribute('aria-pressed', 'true')
  await expect(tiles.nth(2)).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Tab')
  await expect(tiles.nth(2)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(demo.getByText('Picked: Bar stool')).toBeVisible()

  await expect(demo.getByText('No products yet.')).toBeVisible()
})

test('a file picker opens the browser picker, hands over the files, and takes the same file twice', async ({ page }) => {
  await openKit(page)
  const demo = part(page, 'File picker')
  const file = { name: 'shelf.png', mimeType: 'image/png', buffer: Buffer.from('not really a png') }
  for (const pick of [1, 2]) {
    const chooser = page.waitForEvent('filechooser')
    await demo.getByRole('button', { name: 'Add photos' }).click()
    await (await chooser).setFiles(file)
    await expect(demo.getByText(`Pick ${pick}: shelf.png`)).toBeVisible()
  }
  await expect(demo.getByRole('button', { name: 'Add a drawing' })).toBeDisabled()
})

test('a pill menu opens below its pill, and above it when there is no room below in the window; it is a menu, not a dialog', async ({ page }) => {
  await openKit(page)
  const pill = page.getByRole('button', { name: /^Status of order #0102: / })
  const menu = page.getByRole('menu', { name: 'Status of order #0102' })
  const boxes = async () => {
    const [button, list] = [await pill.boundingBox(), await menu.boundingBox()]
    if (!button || !list) throw new Error('the pill or its menu is not drawn')
    return { button, list, window: page.viewportSize()?.height ?? 0 }
  }
  /**
   * Scrolls the pill to the middle or the last line of the window and opens its menu from the keyboard: a click
   * would let the browser tool scroll the pill somewhere else first.
   */
  async function openAt(where: 'center' | 'end') {
    await pill.evaluate((node, block) => node.scrollIntoView({ block, behavior: 'instant' }), where)
    await pill.evaluate((node) => (node as HTMLElement).focus({ preventScroll: true }))
    await expect(pill).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(menu).toBeVisible()
    return boxes()
  }

  // With room below: under its pill, whole
  const below = await openAt('center')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  expect(below.list.y).toBeGreaterThanOrEqual(below.button.y + below.button.height)
  expect(below.list.y + below.list.height).toBeLessThanOrEqual(below.window)
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // On the last line of the window: above its pill, whole, and the keys work the same
  const above = await openAt('end')
  expect(above.button.y + above.button.height).toBeGreaterThan(above.window - 60)
  expect(above.list.y + above.list.height).toBeLessThanOrEqual(above.button.y)
  expect(above.list.y).toBeGreaterThanOrEqual(0)
  await expect(page.getByRole('menuitemradio', { name: 'In production', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('menuitemradio', { name: 'Built', exact: true })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(pill).toBeFocused()

  // Back where there is room, it opens below again
  const again = await openAt('center')
  expect(again.list.y).toBeGreaterThanOrEqual(again.button.y + again.button.height)
})
