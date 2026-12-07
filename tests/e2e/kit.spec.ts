import { expect, test, type Locator } from '@playwright/test'
import { sessionCookie } from './session'

const admin = { id: 'e2e-admin', email: 'a@example.com', name: 'Dylan Test', role: 'admin' as const }

test.beforeEach(async ({ context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
})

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
  await page.goto('/kit')
  const trigger = page.getByRole('button', { name: 'Actions: File sales tax' }).first()
  await trigger.scrollIntoViewIfNeeded()
  await trigger.click()
  const panel = page.getByRole('menu', { name: 'Actions: File sales tax' }).locator('xpath=..')
  await expect(panel).toBeVisible()
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  expect(await fullyShown(panel)).toBe(true)
})

test('a dialog taller than the screen keeps its buttons on screen', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 })
  await page.goto('/kit')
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
  await page.goto('/kit')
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
  await page.goto('/kit')
  const widths = await listIn(page, 'List, a fixed last column').locator('[data-list-cell="total"]').evaluateAll((cells) => cells.map((c) => c.getBoundingClientRect().width))
  expect(widths).toHaveLength(4)
  for (const w of widths) expect(w).toBeCloseTo(120, 0)
})
