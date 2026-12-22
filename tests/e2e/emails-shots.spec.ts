import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { strangerAddresses } from '../../scripts/strangerAddresses'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import { makeOrder } from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Screenshots of the Emails tab and the templates, for review. Skipped unless A7_SHOTS_DIR names a folder. The
// spec arranges the pages so that only invented rows are on them (the "E2E emails-shots: " orders, and 25
// e2e-shots- subscribers, the size of a page, newer than every other row), and before any picture is taken it
// reads the page's text and FAILS if an address that does not end @example.test is anywhere on it. Nothing is
// masked and no other row is touched.
const DIR = process.env.A7_SHOTS_DIR
const PREFIX = 'E2E emails-shots: '
const SUBSCRIBER = 'e2e-shots-'
test.skip(!DIR, 'A7_SHOTS_DIR is not set')

/** Fails the spec if the text or markup holds an address that is not an invented one. Never prints the address. */
function assertOnlyInvented(where: string, text: string) {
  // The run's own two users are invented (users.ts): the signed-in one is in the page's markup, never in a picture
  const strangers = strangerAddresses(text, [admin.email, creator.email])
  expect(strangers.length, `${where} holds ${strangers.length} address(es) that are not @example.test: no picture is taken`).toBe(0)
}

/** The page's visible text, its whole HTML (attributes too) and every frame's HTML. */
async function assertPageHoldsOnlyInvented(page: Page, where: string) {
  assertOnlyInvented(`${where}, its text`, await page.evaluate(() => document.body.innerText))
  assertOnlyInvented(`${where}, its markup`, await page.content())
  for (const frame of page.frames()) assertOnlyInvented(`${where}, a frame's markup`, await frame.content())
}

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
  // 25 is a page: the first page of the list is all of them, newer than the rows already there
  for (let n = 0; n < 25; n += 1) {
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
    // The wordmark is this repo's own file, wherever the preview says it loads from (the website's address when the run has one set, else this app's path)
    const html = (await page.locator('iframe').getAttribute('srcdoc'))!.replace(/(?:https?:\/\/[^"'\s/]+)?\/images\/email\/wordmark\.png/g, wordmark)
    assertOnlyInvented(`the ${file} template`, html)
    const path = join(dir, `template-${file}.html`)
    writeFileSync(path, html)
    for (const [width, name] of [[390, 'phone'], [680, 'desktop']] as const) {
      await page.setViewportSize({ width, height: 900 })
      await page.goto(`file://${path}`)
      await assertPageHoldsOnlyInvented(page, `the ${file} template at ${width}`)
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
    // The hard stop: the page's text, its markup and every frame's markup hold no address but an invented one
    await assertPageHoldsOnlyInvented(page, `the Emails tab at ${width}`)
    await page.screenshot({ path: join(dir, `emails-tab-${width}.png`), fullPage: true })
  }
})
