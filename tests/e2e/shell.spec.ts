import { expect, test } from '@playwright/test'
import { sessionCookie } from './session'

const admin = { id: 'e2e-admin', email: 'a@example.com', name: 'Dylan Test', role: 'admin' as const }
const creator = { id: 'e2e-creator', email: 'c@example.com', name: 'Mateo Test', role: 'creator' as const }

test('signed out, a page sends you to login and remembers where you were going', async ({ page }) => { await page.goto('/orders'); await expect(page).toHaveURL(/\/login\?callbackUrl=%2Forders$/) })
test('signed out, the API answers 401', async ({ request }) => { expect((await request.get('/api/anything')).status()).toBe(401) })
test('admin sees six items and the kit', async ({ page, context, baseURL }) => { await context.addCookies([await sessionCookie(admin, baseURL)]); await page.goto('/'); await expect(page.getByRole('navigation').getByRole('link')).toHaveText(['Home', 'Projects', 'Calendar', 'Orders', 'Products', 'Expenses']); await page.goto('/kit'); await expect(page.getByRole('heading', { level: 1, name: 'Kit' })).toBeVisible() })
test('creator sees three items and is turned back from Orders and the kit', async ({ page, context, baseURL }) => { await context.addCookies([await sessionCookie(creator, baseURL)]); await page.goto('/orders'); await expect(page).toHaveURL('http://localhost:3100/'); await expect(page.getByRole('navigation').getByRole('link')).toHaveText(['Home', 'Projects', 'Calendar']); await page.goto('/kit'); await expect(page).toHaveURL('http://localhost:3100/') })
test('a wrong password says so and keeps the email', async ({ page }) => { await page.goto('/login'); await page.getByLabel('Email').fill('nobody@example.com'); await page.getByLabel('Password').fill('wrong'); await page.getByRole('button', { name: 'Sign in' }).click(); await expect(page.getByText('Wrong email or password.')).toBeVisible(); await expect(page.getByLabel('Email')).toHaveValue('nobody@example.com') })
test('the account menu opens under its button, lined up on the right, at least 200px wide', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/')
  const button = page.getByRole('button', { name: 'Account' })
  await button.click()
  const panel = page.getByRole('menu', { name: 'Account' }).locator('xpath=..')
  await expect(panel).toBeVisible()
  // The panel pops in with a scale; measure it at rest
  await panel.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)))
  const b = (await button.boundingBox())!
  const p = (await panel.boundingBox())!
  expect(Math.abs(p.x + p.width - (b.x + b.width))).toBeLessThanOrEqual(2)
  expect(p.y).toBeGreaterThanOrEqual(b.y + b.height)
  expect(p.width).toBeGreaterThanOrEqual(200)
})
test('every page has exactly one h1', async ({ page, context, baseURL }) => { await context.addCookies([await sessionCookie(admin, baseURL)]); for (const path of ['/', '/projects', '/calendar', '/orders', '/products', '/expenses', '/settings', '/kit']) { await page.goto(path); await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1) } })
test('every answer carries the security headers and no powered-by', async ({ request }) => {
  const headers = (await request.get('/login')).headers()
  expect(headers['x-frame-options']).toBe('DENY')
  expect(headers['content-security-policy']).toBe("frame-ancestors 'none'")
  expect(headers['x-content-type-options']).toBe('nosniff')
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin')
  expect(headers['x-powered-by']).toBeUndefined()
})
test('pages ask not to be indexed', async ({ page }) => { await page.goto('/login'); await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow') })
