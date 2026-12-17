import { expect, test } from '@playwright/test'
import { sessionCookie } from './session'
import { admin, creator } from './users'

test('signed out, a page sends you to login and remembers where you were going', async ({ page }) => { await page.goto('/orders'); await expect(page).toHaveURL(/\/login\?callbackUrl=%2Forders$/) })
test('signed out, the API answers 401', async ({ request }) => { expect((await request.get('/api/anything')).status()).toBe(401) })
test('admin sees seven items and the kit', async ({ page, context, baseURL }) => { await context.addCookies([await sessionCookie(admin, baseURL)]); await page.goto('/'); await expect(page.getByRole('navigation').getByRole('link')).toHaveText(['Home', 'Projects', 'Calendar', 'Orders', 'Products', 'Expenses', 'Emails']); await page.goto('/kit'); await expect(page.getByRole('heading', { level: 1, name: 'Kit' })).toBeVisible() })
test('creator sees three items and is turned back from Orders and the kit', async ({ page, context, baseURL }) => { await context.addCookies([await sessionCookie(creator, baseURL)]); await page.goto('/orders'); await expect(page).toHaveURL(`${baseURL}/`); await expect(page.getByRole('navigation').getByRole('link')).toHaveText(['Home', 'Projects', 'Calendar']); await page.goto('/kit'); await expect(page).toHaveURL(`${baseURL}/`) })
test('a session for a user whose row is gone ends on the login form, with no redirect loop', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie({ id: 'e2e-no-such-user', email: 'e2e-gone@example.com', name: 'E2E Gone', role: 'admin' }, baseURL)])
  const redirects: string[] = []
  page.on('response', (response) => { if (response.status() >= 300 && response.status() < 400) redirects.push(response.url()) })
  await page.goto('/projects')
  await expect(page).toHaveURL(/\/login/)
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  // One hop from the office to /login, then it stays
  expect(redirects.length).toBeLessThanOrEqual(2)
  await page.goto('/login')
  await expect(page).toHaveURL(`${baseURL}/login`)
  await expect(page.getByLabel('Email')).toBeVisible()
})
test('signed in, /login goes on to the page asked for, and never to another site', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/login?callbackUrl=/projects')
  await expect(page).toHaveURL(`${baseURL}/projects`)
  for (const outside of ['https://evil.example/x', '//evil.example', '/.//evil.example']) {
    await page.goto(`/login?callbackUrl=${encodeURIComponent(outside)}`)
    await expect(page).toHaveURL(`${baseURL}/`)
  }
})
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
test('the bar links Home with labs\' logo and "Admin", which shows once the tiles have rolled in', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/')
  const home = page.getByRole('banner').getByRole('link', { name: 'Squarage Admin' })
  await expect(home).toHaveAttribute('href', '/')
  await expect(home.getByRole('img', { name: 'Squarage' })).toBeVisible()
  await expect(home.getByText('Admin', { exact: true })).toHaveCSS('opacity', '1', { timeout: 10_000 })
})
test('with reduced motion the logo shows at once', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' })
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const page = await context.newPage()
  await page.goto('/')
  const home = page.getByRole('banner').getByRole('link', { name: 'Squarage Admin' })
  // Long before the roll would finish (600ms wait, then a tile every 400ms: over 4 seconds)
  await expect(home.getByText('Admin', { exact: true })).toHaveCSS('opacity', '1', { timeout: 2_000 })
  await expect(home.locator('svg').first()).toHaveCSS('opacity', '1', { timeout: 2_000 })
  await context.close()
})
test('the login page shows the logo and "Admin", finished', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByRole('img', { name: 'Squarage' })).toBeVisible()
  await expect(page.getByText('Admin', { exact: true })).toHaveCSS('opacity', '1', { timeout: 2_000 })
  await expect(page.locator('main svg').first()).toHaveCSS('opacity', '1', { timeout: 2_000 })
})
// The React that Next 15.5 carries drops a ping that lands mid-render; a refreshed page then shows its old data
// until the next click (it hit Home's quick links and Mine or Everyone). scripts/reactPingBackport.cjs carries
// React's fix into the bundle at build time. This reads the bundle the browser is served, minified: with the fix,
// a ping in the render phase is recorded (`…|=…`); as shipped, the restart was merely skipped (`…&&restart(…)`).
test('the served React records a ping that lands mid-render (the backport is in the bundle)', async ({ request }) => {
  const html = await (await request.get('/login')).text()
  const sources = [...html.matchAll(/src="(\/_next\/static\/chunks\/[^"]+\.js)"/g)].map((match) => match[1])
  const chunks = await Promise.all(sources.map(async (src) => (await request.get(src)).text()))
  const reconcilers = chunks.filter((chunk) => chunk.includes('pingCache'))
  expect(reconcilers.length).toBeGreaterThan(0)
  for (const reconciler of reconcilers) {
    expect(reconciler).not.toMatch(/\?0==\(2&\w+\)&&\w+\(\w+,0\):\w+\|=\w+/)
    expect(reconciler).toMatch(/&&0==\(2&\w+\)\?\w+\(\w+,0\):\w+\|=\w+|\?0==\(2&\w+\)\?\w+\(\w+,0\):\w+\|=\w+:\w+\|=\w+/)
  }
})
