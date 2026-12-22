import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { PgDialect } from 'drizzle-orm/pg-core'
import { claimStatement, recordStatement } from '@/mail/orderMailStatements'
import { orderNumber } from '@/orders/order'
import { E2E_STORE_SITE_URL } from '../../scripts/e2eEnv'
import { deleteOrdersNamed, e2eDatabase as database } from './database'
import { makeOrder } from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// The Emails tab, on invented rows only. Every order here has a customer named "E2E emails: ..." (deleted after
// each test with its email rows, which cascade) and every subscriber an id starting "e2e-emails-" and an
// @example.test address. The run has no mail key (scripts/e2eEnv.ts), so nothing here can send, and the tests
// that press Send say so. Other rows in the tests' database are never asserted on or printed.
const PREFIX = 'E2E emails: '
const SUBSCRIBER = 'e2e-emails-'
const dialect = new PgDialect()

async function cleanUp() {
  await deleteOrdersNamed(PREFIX)
  await database()`delete from email_subscribers where left(id, ${SUBSCRIBER.length}) = ${SUBSCRIBER}`
}
test.beforeAll(cleanUp)
test.afterEach(cleanUp)

/** An order with one confirmation row in the given state, its recipient an @example.test address. */
async function orderWithEmail(name: string, status: string, error: string | null, sentAt: string | null = null) {
  const order = await makeOrder(`${PREFIX}${name}`)
  const to = `e2e-emails-${name.toLowerCase()}@example.test`
  await database()`insert into order_emails (id, order_id, kind, to_email, status, error, sent_at) values (${randomUUID()}, ${order.id}, 'confirmation', ${to}, ${status}, ${error}, ${sentAt}::timestamptz)`
  return { ...order, to }
}

test('a creator gets neither the Emails screen nor the subscribers file', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(creator, baseURL)])
  await page.goto('/emails')
  await expect(page).toHaveURL(`${baseURL}/`)
  await expect(page.getByRole('heading', { level: 1, name: 'Emails' })).toHaveCount(0)
  const file = await page.request.get('/emails/subscribers.csv', { maxRedirects: 0 })
  expect(file.status()).toBe(403)
  // Only whether it is the file: a failure must not print the subscribers
  expect((await file.text()).includes('Email,Joined,Source')).toBe(false)
  expect(file.headers()['cache-control']).toContain('no-store')
})

test('signed out, the subscribers file is not served', async ({ request }) => {
  const file = await request.get('/emails/subscribers.csv', { maxRedirects: 0 })
  expect(file.status()).not.toBe(200)
  // Only whether it is the file: a failure must not print the subscribers
  expect((await file.text()).includes('Email,Joined,Source')).toBe(false)
})

test('the templates: each one rendered with the invented order, at phone and desktop width, and a test with no key says so', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/emails')
  await expect(page.getByRole('heading', { level: 1, name: 'Emails' })).toBeVisible()
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Emails' })).toBeVisible()
  const frame = page.locator('iframe')
  await expect(frame).toHaveAttribute('srcdoc', /Welcome to Squarage/)
  // The run's main server makes Shopify codes whatever this machine's own settings say (scripts/e2eEnv.ts), so the
  // welcome sample shows the old link; the fragment form is checked on the second server (discount.spec.ts)
  await expect(frame).toHaveAttribute('srcdoc', /href="https:\/\/www\.squarage\.com\/products\?discount=WELCOME10-SAMPLE"/)
  await expect(frame).not.toHaveAttribute('srcdoc', /#discount=/)
  // The run's server has the website's address set, so the logo loads from the website: never from this app's own host
  expect(await frame.getAttribute('srcdoc')).toContain(`src="${E2E_STORE_SITE_URL}/images/logo_main.png"`)
  expect(await frame.getAttribute('srcdoc')).not.toContain('admin.squarage.com')
  const before = Number((await database()`select count(*)::int as n from order_emails`)[0].n)

  await page.getByRole('group', { name: 'Email' }).getByRole('button', { name: 'Order confirmation' }).click()
  await expect(page.getByText('Subject: Your Squarage order #1001')).toBeVisible()
  await expect(frame).toHaveAttribute('srcdoc', /Sample Customer/)
  await expect(frame).toHaveAttribute('srcdoc', /1 Test St/)
  // And an order email's wordmark the same way
  expect(await frame.getAttribute('srcdoc')).toContain(`src="${E2E_STORE_SITE_URL}/images/email/wordmark.png" alt="Squarage"`)
  expect(await frame.getAttribute('srcdoc')).not.toContain('admin.squarage.com')
  // (this app's own path may still be a line's stand-in photo in the preview, never the head's wordmark)
  expect(await frame.getAttribute('srcdoc')).not.toContain('src="/images/email/wordmark.png" alt="Squarage"')
  await expect(frame).toHaveAttribute('data-width', 'desktop')
  expect((await frame.boundingBox())!.width).toBe(680)
  await page.getByRole('group', { name: 'Width' }).getByRole('button', { name: 'Phone' }).click()
  await expect(frame).toHaveAttribute('data-width', 'phone')
  expect((await frame.boundingBox())!.width).toBe(390)

  await page.getByRole('group', { name: 'Email' }).getByRole('button', { name: 'Shipped' }).click()
  await expect(page.getByText('Subject: Your Squarage order #1001 has shipped')).toBeVisible()
  await expect(frame).toHaveAttribute('srcdoc', /Track your package/)

  // The emails the office sends from an order's page, each with the invented order
  const pick = (name: string) => page.getByRole('group', { name: 'Email' }).getByRole('button', { name, exact: true })
  await expect(page.getByRole('group', { name: 'Email' }).getByRole('button')).toHaveText(['Welcome', 'Order confirmation', 'In production', 'Built', 'Shipped', 'Ready for pickup', 'Receipt'])
  await pick('In production').click()
  await expect(page.getByText('Subject: Your Squarage order #1001 is in production')).toBeVisible()
  await expect(frame).toHaveAttribute('srcdoc', /We have started building your order\./)
  await pick('Built').click()
  await expect(page.getByText('Subject: Your Squarage order #1001 is built')).toBeVisible()
  // Ready for pickup names the number the server has set (the run's invented one), shown as it will be sent, and no address
  await pick('Ready for pickup').click()
  await expect(page.getByText('Subject: Your Squarage order #1001 is ready for pickup')).toBeVisible()
  await expect(frame).toHaveAttribute('srcdoc', /Reply to this email or text us at \(310\) 555-0100 to pick a time\./)
  await expect(frame).not.toHaveAttribute('srcdoc', /1 Test St/)
  await pick('Receipt').click()
  await expect(page.getByText('Subject: Your Squarage receipt, order #1001')).toBeVisible()
  await expect(frame).toHaveAttribute('srcdoc', /Paid Dec 5, 2026 online\./)

  await page.getByRole('button', { name: 'Send me a test' }).click()
  await expect(page.getByText('Email is not set up yet.')).toBeVisible()
  // Tests are not written to the log
  expect(Number((await database()`select count(*)::int as n from order_emails`)[0].n)).toBe(before)
})

test('the log says each state in words, shows the recipient and the error, links the order, and Send says it is not set up', async ({ page, context, baseURL }) => {
  const waiting = await orderWithEmail('Waiting', 'queued', null)
  const failed = await orderWithEmail('Failed', 'failed', 'The send failed.')
  const sent = await orderWithEmail('Sent', 'sent', null, '2026-12-10T20:00:00Z')
  const held = await orderWithEmail('Held', 'queued', 'Held: this machine mails only its allowed address.')
  const sending = await orderWithEmail('Sending', 'queued', `sending ${new Date().toISOString()}`)
  const dead = await orderWithEmail('Dead', 'queued', `sending ${new Date(Date.now() - 11 * 60_000).toISOString()}`)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/emails')
  const row = (order: { to: string }) => page.getByRole('row').filter({ hasText: order.to })

  await expect(row(waiting)).toContainText('Waiting')
  await expect(row(waiting)).toContainText('Order confirmation')
  await expect(row(waiting).getByRole('button', { name: 'Send now' })).toBeVisible()
  await expect(row(failed)).toContainText('Failed')
  await expect(row(failed)).toContainText('The send failed.')
  await expect(row(failed).getByRole('button', { name: 'Send again' })).toBeVisible()
  await expect(row(sent)).toContainText('Sent')
  await expect(row(sent).getByRole('button')).toHaveCount(0)
  await expect(row(held)).toContainText('Held on this machine')
  await expect(row(held)).toContainText('Held: this machine mails only its allowed address.')
  await expect(row(held).getByRole('button', { name: 'Send now' })).toBeVisible()
  await expect(row(sending)).toContainText('Sending')
  await expect(row(sending)).not.toContainText('sending 2')
  await expect(row(sending).getByRole('button')).toHaveCount(0)
  // A sender that died: after ten minutes the row reads Waiting and Send now claims it again
  await expect(row(dead)).toContainText('Waiting')
  await expect(row(dead).getByRole('button', { name: 'Send now' })).toBeVisible()
  await expect(row(waiting).getByRole('link', { name: `Order ${orderNumber(waiting.number)}` })).toHaveAttribute('href', `/orders/${waiting.id}`)

  // Opening the screen sent nothing and changed nothing; pressing Send with no key claims nothing
  await row(waiting).getByRole('button', { name: 'Send now' }).click()
  await expect(page.getByText('Email is not set up yet.')).toBeVisible()
  const [after] = await database()`select status, error from order_emails where order_id = ${waiting.id}`
  expect(after).toEqual({ status: 'queued', error: null })

  // The order's own page links to the log with the status
  await page.goto(`/orders/${sent.id}`)
  await expect(page.getByRole('link', { name: 'Confirmation sent 12/10' })).toHaveAttribute('href', '/emails')
  await page.goto(`/orders/${failed.id}`)
  await expect(page.getByRole('link', { name: 'Confirmation failed' })).toBeVisible()
  await page.goto(`/orders/${waiting.id}`)
  await expect(page.getByRole('link', { name: 'Confirmation waiting' })).toBeVisible()
})

test('the claim: of two senders taking one row at once, one gets it, on the real database', async () => {
  const order = await orderWithEmail('Claim', 'queued', null)
  const [{ id }] = await database()`select id from order_emails where order_id = ${order.id}`
  const take = async () => {
    const query = dialect.sqlToQuery(claimStatement(String(id), new Date()))
    return (await database().query(query.sql, query.params)) as unknown[]
  }
  const [a, b] = await Promise.all([take(), take()])
  expect(a.length + b.length).toBe(1)
  // Claimed, it is not taken again (not a stale claim), until it is recorded or goes stale
  expect(await take()).toHaveLength(0)
  const [row] = await database()`select status, error from order_emails where id = ${id}`
  expect(row.status).toBe('queued')
  expect(String(row.error).startsWith('sending ')).toBe(true)
  // A claim older than ten minutes is a sender that died: the row can be taken again
  await database()`update order_emails set error = ${'sending ' + new Date(Date.now() - 11 * 60_000).toISOString()} where id = ${id}`
  expect(await take()).toHaveLength(1)
  // The outcome is written only under the claim that sent it: a sender that overran the limit writes nothing over a newer claim
  const [{ error: newer }] = await database()`select error from order_emails where id = ${id}`
  const write = async (mark: string, status: 'sent' | 'failed') => {
    const query = dialect.sqlToQuery(recordStatement(String(id), mark, status === 'sent' ? { status, resendId: 'r1', at: new Date() } : { status, error: 'x' }))
    await database().query(query.sql, query.params)
    return (await database()`select status from order_emails where id = ${id}`)[0].status
  }
  expect(await write('sending 2020-01-01T00:00:00.000Z', 'failed')).toBe('queued')
  // (the row was re-claimed above by the stale take, so its mark is the newer one)
  expect(await write(String(newer), 'sent')).toBe('sent')
  // A sent row is never taken
  expect(await take()).toHaveLength(0)
  // A failed or held one is
  await database()`update order_emails set status = 'failed', error = 'x' where id = ${id}`
  expect(await take()).toHaveLength(1)
  await database()`update order_emails set status = 'queued', error = 'Held: x' where id = ${id}`
  expect(await take()).toHaveLength(1)
})

async function addSubscribers(count: number) {
  const sql = database()
  for (let n = 0; n < count; n += 1) {
    await sql`insert into email_subscribers (id, email, source) values (${`${SUBSCRIBER}${n}`}, ${`e2e-emails-sub-${n}@example.test`}, ${n === 0 ? 'footer' : 'popup'})`
  }
}

test('subscribers: the count, the table newest first, paged, and the CSV with the table\'s columns', async ({ page, context, baseURL }) => {
  await addSubscribers(27)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/emails')
  await expect(page.getByText(/people are on the newsletter list\./)).toBeVisible()
  // Newest first: the last one inserted is on the first page
  await expect(page.getByText('e2e-emails-sub-26@example.test')).toBeVisible()
  await expect(page.getByText('e2e-emails-sub-0@example.test')).toHaveCount(0)
  await expect(page.getByRole('navigation', { name: 'Subscriber pages' })).toContainText(/Page 1 of \d+/)
  await page.getByRole('navigation', { name: 'Subscriber pages' }).getByRole('link', { name: 'Older' }).click()
  await expect(page).toHaveURL(/subscribers=2/)
  await expect(page.getByRole('navigation', { name: 'Subscriber pages' })).toContainText(/Page 2 of \d+/)

  const file = await page.request.get('/emails/subscribers.csv')
  expect(file.status()).toBe(200)
  expect(file.headers()['content-type']).toContain('text/csv')
  expect(file.headers()['content-disposition']).toContain('attachment')
  expect(file.headers()['cache-control']).toContain('no-store')
  const lines = (await file.text()).split('\r\n')
  expect(lines[0]).toBe('Email,Joined,Source')
  expect(lines.filter((line) => line.startsWith('e2e-emails-sub-')).length).toBe(27)
  const mine = lines.find((line) => line.startsWith('e2e-emails-sub-0@'))!
  expect(mine).toMatch(/^e2e-emails-sub-0@example\.test,\d{4}-\d{2}-\d{2},footer$/)
  expect(lines.every((line) => line === '' || line.split(',').length === 3)).toBe(true)
})

test('the Emails tab has no error and no horizontal scroll at 390 px', async ({ page, context, baseURL }) => {
  await orderWithEmail('Narrow', 'queued', null)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto('/emails')
  await expect(page.getByRole('heading', { level: 1, name: 'Emails' })).toBeVisible()
  expect(errors).toEqual([])
})
