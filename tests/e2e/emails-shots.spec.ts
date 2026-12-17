import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import { makeOrder } from './orders'
import { sessionCookie } from './session'
import { admin } from './users'

// Screenshots of the Emails tab and the templates, for review. Skipped unless A7_SHOTS_DIR names a folder. Only
// invented rows (the "E2E emails-shots: " orders and the e2e-shots- subscribers) are on the screen: every other
// address the tests' database holds is replaced in the page before the picture is taken.
const DIR = process.env.A7_SHOTS_DIR
const PREFIX = 'E2E emails-shots: '
const SUBSCRIBER = 'e2e-shots-'
test.skip(!DIR, 'A7_SHOTS_DIR is not set')

async function cleanUp() {
  await deleteOrdersNamed(PREFIX)
  await database()`delete from email_subscribers where left(id, ${SUBSCRIBER.length}) = ${SUBSCRIBER}`
}
test.beforeAll(cleanUp)
test.afterAll(cleanUp)

test('the templates and the three parts', async ({ page, context, baseURL }) => {
  test.setTimeout(240_000)
  const dir = DIR!
  mkdirSync(dir, { recursive: true })
  const sql = database()
  const rows: [string, string, string | null, string | null][] = [
    ['Waiting', 'queued', null, null],
    ['Failed', 'failed', 'Resend refused it (validation_error)', null],
    ['Sent', 'sent', null, new Date().toISOString()],
    ['Held', 'queued', 'Held: this machine mails only its allowed address.', null],
  ]
  for (const [name, status, error, sentAt] of rows) {
    const order = await makeOrder(`${PREFIX}${name}`)
    await sql`insert into order_emails (id, order_id, kind, to_email, status, error, sent_at) values (${randomUUID()}, ${order.id}, 'confirmation', ${`${name.toLowerCase()}@example.test`}, ${status}, ${error}, ${sentAt}::timestamptz)`
  }
  for (let n = 0; n < 8; n += 1) {
    await sql`insert into email_subscribers (id, email, source) values (${`${SUBSCRIBER}${n}`}, ${`subscriber${n}@example.test`}, ${n % 3 === 0 ? 'footer' : 'popup'})`
  }
  await context.addCookies([await sessionCookie(admin, baseURL)])

  // The templates: the HTML as the tab renders it, saved as files and photographed whole at 390 and 680 px
  await page.setViewportSize({ width: 1280, height: 1000 })
  await page.goto('/emails')
  const wordmark = `file://${resolve('public/images/email/wordmark.png')}`
  for (const [label, file] of [['Welcome', 'welcome'], ['Order confirmation', 'confirmation'], ['Shipped', 'shipped']] as const) {
    await page.getByRole('group', { name: 'Email' }).getByRole('button', { name: label, exact: true }).click()
    await expect(page.getByText(`${label === 'Welcome' ? 'Subject: Welcome' : 'Subject: Your Squarage'}`)).toBeVisible()
    const html = (await page.locator('iframe').getAttribute('srcdoc'))!.replaceAll('/images/email/wordmark.png', wordmark)
    const path = join(dir, `template-${file}.html`)
    writeFileSync(path, html)
    for (const [width, name] of [[390, 'phone'], [680, 'desktop']] as const) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`file://${path}`)
      await page.screenshot({ path: join(dir, `template-${file}-${name}.png`), fullPage: true })
    }
    await page.setViewportSize({ width: 1280, height: 1000 })
    await page.goto('/emails')
  }

  // The tab's three parts at 1280 and 390
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto('/emails')
    await page.getByRole('group', { name: 'Email' }).getByRole('button', { name: 'Order confirmation' }).click()
    await expect(page.locator('iframe')).toHaveAttribute('srcdoc', /Sample Customer/)
    // The picker's pill glides for 200 ms
    await page.waitForTimeout(400)
    // Any address that is not an invented one is replaced before the picture
    await page.evaluate(() => {
      const mine = /(@example\.test)$/
      for (const cell of document.querySelectorAll('[role="cell"]')) {
        const text = (cell.textContent ?? '').trim()
        if (/^\S+@\S+$/.test(text) && !mine.test(text)) cell.textContent = 'hidden@example.test'
      }
    })
    await page.screenshot({ path: join(dir, `emails-tab-${width}.png`), fullPage: true })
  }
})
