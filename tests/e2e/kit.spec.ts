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
