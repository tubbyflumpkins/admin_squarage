import { randomUUID } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { Client } from '@neondatabase/serverless'
import { PgDialect } from 'drizzle-orm/pg-core'
import { expect, test, type Page } from '@playwright/test'
import { passwordUpdate } from '@/settings/passwordStatement'
import { roleUpdate } from '@/settings/roleStatement'
import { deleteE2EUserEmailed, e2eDatabase as database, e2eDatabaseAddress } from './database'
import { fakeStripe } from './fakeStripe'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// The tests' database is a branch of the copy: its users are the studio's real ones, and they sign in with these rows: this spec
// never changes a real user's role, name, email or password. Its one person, E2E Person, has an @example.com
// address and is deleted straight from the database after each test, pass or fail (the app has no delete).
// The lead time is put back as it was found: the row removed if there was none, its value restored if there was.
// Changing your own password is done only by the run's own E2E Creator, whose hash and session cutoff are put back
// after it, pass or fail; no real password changes.
const EMAIL = 'e2e-person@example.com'
const NAME = 'E2E Person'
const cleanUp = () => deleteE2EUserEmailed(EMAIL)

let leadTime: string | null = null
test.beforeAll(async () => {
  await cleanUp()
  const [row] = await database()`select value from settings where key = 'lead_time_days'`
  leadTime = row ? String(row.value) : null
})
test.afterEach(async () => {
  await cleanUp()
  if (leadTime === null) await database()`delete from settings where key = 'lead_time_days'`
  else await database()`update settings set value = ${leadTime} where key = 'lead_time_days'`
})

/**
 * The page's errors. A resource from another site that fails to load is not the page's: Home, where a creator
 * lands, draws the real quick links' site icons, and one of those can answer 404.
 */
function errorsOf(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const from = message.location().url
    if (from && new URL(from).origin !== new URL(page.url()).origin) return
    errors.push(message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

const personRow = (page: Page) => page.getByRole('row').filter({ has: page.getByRole('button', { name: `More actions for ${NAME}` }) })
const storedRole = async () => (await database()`select role from users where email = ${EMAIL}`)[0]?.role ?? null
/** Whether the stored hash differs from `before`, without ever handing the hash to an expectation's message. */
const hashOf = async () => String((await database()`select password from users where email = ${EMAIL}`)[0]?.password ?? '')

async function choose(page: Page, item: string) {
  await personRow(page).getByRole('button', { name: `More actions for ${NAME}` }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

test('an admin adds E2E Person as a creator, makes them admin and creator again, and resets their password', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible()

  await page.getByRole('button', { name: 'Add user' }).click()
  let dialog = page.getByRole('dialog', { name: 'Add user' })
  await dialog.getByLabel('Name').fill(NAME)
  await dialog.getByLabel('Email').fill('  E2E-Person@Example.COM ')
  await expect(dialog.getByLabel('Role')).toHaveValue('creator')
  await expect(dialog.getByLabel('Password')).toHaveAttribute('autocomplete', 'new-password')
  await dialog.getByLabel('Password').fill(randomUUID())
  await dialog.getByRole('button', { name: 'Add' }).click()
  await expect(dialog).toBeHidden()
  await expect(personRow(page)).toContainText(EMAIL)
  await expect(personRow(page)).toContainText('Creator')
  expect(await storedRole()).toBe('creator')

  // The same email again, in other capitals, is refused
  await page.getByRole('button', { name: 'Add user' }).click()
  dialog = page.getByRole('dialog', { name: 'Add user' })
  await dialog.getByLabel('Name').fill(`${NAME} twice`)
  await dialog.getByLabel('Email').fill('E2E-PERSON@example.com')
  await dialog.getByLabel('Password').fill(randomUUID())
  await dialog.getByRole('button', { name: 'Add' }).click()
  await expect(dialog.getByText('Someone has that email already.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  expect((await database()`select count(*)::int as n from users where lower(email) = ${EMAIL}`)[0].n).toBe(1)

  await choose(page, 'Make admin')
  await expect(personRow(page)).toContainText('Admin')
  await expect.poll(storedRole).toBe('admin')
  await choose(page, 'Make creator')
  await expect(personRow(page)).toContainText('Creator')
  await expect.poll(storedRole).toBe('creator')

  const before = await hashOf()
  await choose(page, 'Reset password')
  dialog = page.getByRole('dialog', { name: `Reset password for ${NAME}` })
  await dialog.getByLabel('New password').fill('short')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog.getByText('Use at least 10 characters.')).toBeVisible()
  await dialog.getByLabel('New password').fill(randomUUID())
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await hashOf()) !== before).toBe(true)
  expect(await hashOf()).toMatch(/^\$2[aby]\$10\$/)

  expect(errors).toEqual([])
})

test("the admin's own row offers Change password, never a role change or a reset", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/settings')
  await page.getByRole('button', { name: `More actions for ${admin.name}` }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Change password'])
  await page.getByRole('menuitem', { name: 'Change password' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()
})

test('the Payments card: the run has an invented test key (the fake Stripe), so it reads Test mode, with the tax switch and no bank switch', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/settings')
  await expect(page.getByRole('heading', { level: 3, name: 'Payments' })).toBeVisible()
  await expect(page.getByText('Test mode')).toBeVisible()
  await expect(page.getByText('The Stripe key does not look right.')).toHaveCount(0)
  // The run has a signing secret: nothing says it is missing, and a line says whether Stripe has written
  await expect(page.getByText(/The signing secret is missing/)).toHaveCount(0)
  await expect(page.getByText(/^(Last message from Stripe: .+|No message from Stripe yet\.)$/)).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Stripe works out sales tax' })).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Customers may pay by bank' })).toHaveCount(0)
  await expect(page.getByText('Payment methods are switched on and off in Stripe.')).toBeVisible()
  expect(errors).toEqual([])
})

test('Stripe Tax on the Payments card: a line says when it is not set up, has no registration or could not be checked; turning it on is refused while not set up or not checked', async ({ page, context, baseURL }) => {
  test.setTimeout(60_000)
  const [stored] = await database()`select value from settings where key = 'stripe_tax'`
  const TAX = 'Stripe works out sales tax'
  try {
    await database()`insert into settings (key, value, updated_at) values ('stripe_tax', 'false', now()) on conflict (key) do update set value = 'false'`
    await context.addCookies([await sessionCookie(admin, baseURL)])
    const errors = errorsOf(page)
    const lines = page.getByText(/Stripe Tax is not set up yet|Stripe has no tax registration|Could not check Stripe Tax/)

    // Ready (the fake's default): nothing said
    await fakeStripe.reset()
    await page.goto('/settings')
    await expect(page.getByRole('switch', { name: TAX })).toBeVisible()
    await expect(lines).toHaveCount(0)

    await fakeStripe.answer({ tax: 'active', registration: false })
    await page.goto('/settings')
    await expect(page.getByText('Stripe has no tax registration. No tax would be charged.')).toBeVisible()

    await fakeStripe.answer({ tax: 'error' })
    await page.goto('/settings')
    await expect(page.getByText('Could not check Stripe Tax.')).toBeVisible()
    // Turning it on while Stripe cannot be read is refused too, and the switch goes back
    await page.getByRole('switch', { name: TAX }).click()
    await expect(page.getByText('Could not check Stripe Tax. Try again.')).toBeVisible()
    await expect(page.getByRole('switch', { name: TAX })).toHaveAttribute('aria-checked', 'false')
    expect((await database()`select value from settings where key = 'stripe_tax'`)[0].value).toBe('false')

    await fakeStripe.answer({ tax: 'pending' })
    await page.goto('/settings')
    await expect(page.getByText('Stripe Tax is not set up yet. Add your business address in Stripe.')).toBeVisible()
    // Turning it on is refused, said on the card, and the switch goes back; nothing is stored
    await page.getByRole('switch', { name: TAX }).click()
    await expect(page.getByText('Stripe Tax is not set up yet. Add your business address in Stripe first.')).toBeVisible()
    await expect(page.getByRole('switch', { name: TAX })).toHaveAttribute('aria-checked', 'false')
    expect((await database()`select value from settings where key = 'stripe_tax'`)[0].value).toBe('false')
    expect(errors).toEqual([])
  } finally {
    await fakeStripe.reset()
    if (stored === undefined) await database()`delete from settings where key = 'stripe_tax'`
    else await database()`update settings set value = ${stored.value} where key = 'stripe_tax'`
  }
})

test('an admin saves lead time 31, then 30', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/settings')
  const field = page.getByLabel('Due after')
  await expect(page.getByText('An order is due this many days after it is paid.')).toBeVisible()
  const stored = async () => (await database()`select value from settings where key = 'lead_time_days'`)[0]?.value ?? null

  for (const days of ['31', '30']) {
    await field.fill(days)
    await page.locator('section').filter({ has: page.getByRole('heading', { name: 'Orders' }) }).getByRole('button', { name: 'Save' }).click()
    await expect.poll(stored).toBe(days)
    await page.reload()
    await expect(field).toHaveValue(days)
  }
  expect(errors).toEqual([])
})

test('a creator opening /settings lands on Home, and can open /account from the menu', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(creator, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/settings')
  await expect(page).toHaveURL(`${baseURL}/`)
  await expect(page.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible()

  await page.getByRole('button', { name: 'Account' }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Change password', 'Sign out'])
  await page.getByRole('menuitem', { name: 'Change password' }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()
  await expect(page.getByRole('main').getByText(creator.name, { exact: true })).toBeVisible()
  await expect(page.getByRole('main').getByText(creator.email, { exact: true })).toBeVisible()
  await expect(page.getByLabel('Current password')).toHaveAttribute('autocomplete', 'current-password')
  await expect(page.getByLabel('New password')).toHaveAttribute('autocomplete', 'new-password')
  await expect(page.getByLabel('New again')).toHaveAttribute('autocomplete', 'new-password')
  expect(errors).toEqual([])
})

// E2E Creator changes their own password. Their stored hash is kept and put back after, pass or fail, and the
// session cutoff the change wrote is deleted, so later specs' minted sessions for them are let in. The passwords
// are random and never kept.
test.describe('a password change ends sessions', () => {
  let storedHash: string | null = null
  const OLD = `E2E old ${randomUUID()}`
  const NEW = `E2E new ${randomUUID()}`
  test.beforeEach(async () => {
    storedHash = String((await database()`select password from users where id = ${creator.id}`)[0].password)
    await database()`update users set password = ${await bcrypt.hash(OLD, 10)} where id = ${creator.id}`
  })
  // Each step runs whatever the other does; a step that failed then fails the test, loudly
  test.afterEach(async () => {
    const hash = storedHash
    storedHash = null
    const steps = await Promise.allSettled([
      database()`delete from session_cutoffs where user_id = ${creator.id}`,
      hash === null ? Promise.resolve() : database()`update users set password = ${hash} where id = ${creator.id}`,
    ])
    const failed = steps.filter((step) => step.status === 'rejected')
    if (failed.length > 0) throw new Error(`E2E Creator's cleanup failed in ${failed.length} step(s): their session cutoff or password may be left changed`)
  })

  test("changing your own password signs out every other session, and only the new one signs in", async ({ browser, baseURL }) => {
    const cookie = await sessionCookie(creator, baseURL)
    const here = await browser.newContext({ baseURL })
    const there = await browser.newContext({ baseURL })
    try {
      await here.addCookies([cookie])
      await there.addCookies([cookie])
      const mine = await here.newPage()
      const other = await there.newPage()
      await other.goto('/account')
      await expect(other.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()

      await mine.goto('/account')
      await mine.getByLabel('Current password').fill(OLD)
      await mine.getByLabel('New password').fill(NEW)
      await mine.getByLabel('New again').fill(NEW)
      await mine.getByRole('button', { name: 'Change password' }).click()
      // This session is signed out, to the sign-in page saying why
      await expect(mine).toHaveURL(`${baseURL}/login?password=changed`)
      await expect(mine.getByText('Password changed. Sign in with the new one.')).toBeVisible()
      expect((await database()`select count(*)::int as n from session_cutoffs where user_id = ${creator.id}`)[0].n).toBe(1)

      // The other session's next page load lands on the sign-in page, and stays there: the cut-off token does not loop
      await other.goto('/account')
      await expect(other).toHaveURL(`${baseURL}/login?callbackUrl=%2Faccount`)
      await expect(other.getByRole('button', { name: 'Sign in' })).toBeVisible()

      // The old password is refused; the new one signs in, on to the page asked for
      await other.getByLabel('Email').fill(creator.email)
      await other.getByLabel('Password').fill(OLD)
      await other.getByRole('button', { name: 'Sign in' }).click()
      await expect(other.getByRole('alert').filter({ hasText: 'Wrong email or password.' })).toBeVisible()
      await other.getByLabel('Password').fill(NEW)
      await other.getByRole('button', { name: 'Sign in' }).click()
      await expect(other).toHaveURL(`${baseURL}/account`)
      await expect(other.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()
      // And it stays signed in on the next load
      await other.reload()
      await expect(other.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()
    } finally {
      await here.close()
      await there.close()
    }
  })
})

// No browser: the role statement on the tests' database, against a temporary `users` table of this session only, which
// shadows the real one (pg_temp comes first in the search path), inside a transaction that is rolled back.
test('the role statement itself refuses to demote the last admin, whatever the caller read', async () => {
  const client = new Client({ connectionString: e2eDatabaseAddress() })
  client.on('error', () => {})
  await client.connect()
  const run = async (args: Parameters<typeof roleUpdate>[0]) => {
    const query = new PgDialect().sqlToQuery(roleUpdate(args))
    return (await client.query<{ found: boolean; changed: boolean }>(query.sql, query.params)).rows[0]
  }
  try {
    await client.query('begin')
    await client.query('create temporary table users (id varchar(255) primary key, role varchar(50) not null) on commit drop')
    // The statement must see the temporary table, never the real one
    expect((await client.query(`select count(*)::int as n, (select relpersistence from pg_class where oid = 'users'::regclass) as kind from users`)).rows[0]).toEqual({ n: 0, kind: 't' })
    await client.query(`insert into users (id, role) values ('t-a', 'admin'), ('t-b', 'creator'), ('t-c', 'creator')`)
    const roles = async () => Object.fromEntries((await client.query<{ id: string; role: string }>('select id, role from users order by id')).rows.map((r) => [r.id, r.role]))

    // One admin: demoting them changes nothing, whoever asks
    expect(await run({ actorId: 't-b', targetId: 't-a', role: 'creator' })).toEqual({ found: true, changed: false })
    // Nobody changes their own role
    expect(await run({ actorId: 't-a', targetId: 't-a', role: 'creator' })).toEqual({ found: true, changed: false })
    // Promoting is allowed; then one of two admins may be demoted, and then the last one may not
    expect(await run({ actorId: 't-a', targetId: 't-b', role: 'admin' })).toEqual({ found: true, changed: true })
    expect(await run({ actorId: 't-b', targetId: 't-a', role: 'creator' })).toEqual({ found: true, changed: true })
    expect(await run({ actorId: 't-c', targetId: 't-b', role: 'creator' })).toEqual({ found: true, changed: false })
    expect(await roles()).toEqual({ 't-a': 'creator', 't-b': 'admin', 't-c': 'creator' })
    // A demoted admin's change already in flight does not land: t-a is a creator now, and cannot promote t-c
    expect(await run({ actorId: 't-a', targetId: 't-c', role: 'admin' })).toEqual({ found: true, changed: false })
    // Nor can a creator promote anyone
    expect(await run({ actorId: 't-c', targetId: 't-a', role: 'admin' })).toEqual({ found: true, changed: false })
    expect(await roles()).toEqual({ 't-a': 'creator', 't-b': 'admin', 't-c': 'creator' })
    // Someone who is not there
    expect(await run({ actorId: 't-b', targetId: 't-gone', role: 'admin' })).toEqual({ found: false, changed: false })
  } finally {
    await client.query('rollback').catch(() => {})
    await client.end()
  }
})

// No browser: the password statement on temporary `users` and `session_cutoffs` tables of this session only, which
// shadow the real ones, inside a transaction that is rolled back. The hashes are stand-in strings.
test('the password statement writes the hash and the cutoff together, or neither', async () => {
  const client = new Client({ connectionString: e2eDatabaseAddress() })
  client.on('error', () => {})
  await client.connect()
  const run = async (args: Parameters<typeof passwordUpdate>[0]) => {
    const query = new PgDialect().sqlToQuery(passwordUpdate(args))
    return (await client.query<{ changed: boolean }>(query.sql, query.params)).rows[0]
  }
  const state = async () => ({
    users: Object.fromEntries((await client.query<{ id: string; password: string }>('select id, password from users order by id')).rows.map((r) => [r.id, r.password])),
    cutoffs: (await client.query<{ user_id: string; now: boolean }>('select user_id, valid_after = now() as now from session_cutoffs order by user_id')).rows,
  })
  try {
    await client.query('begin')
    await client.query('create temporary table users (id varchar(255) primary key, password text not null) on commit drop')
    // t-c's cutoff cannot be written: its password must then not be either
    await client.query(`create temporary table session_cutoffs (user_id varchar(255) primary key references users(id) on delete cascade check (user_id <> 't-c'), valid_after timestamptz not null) on commit drop`)
    expect((await client.query(`select relpersistence as kind from pg_class where oid = 'session_cutoffs'::regclass`)).rows[0]).toEqual({ kind: 't' })
    await client.query(`insert into users (id, password) values ('t-a', 'h0'), ('t-b', 'h0'), ('t-c', 'h0')`)

    // Held to a hash that is no longer stored: nothing is written
    expect(await run({ userId: 't-a', hash: 'h1', heldTo: 'other' })).toEqual({ changed: false })
    expect(await state()).toEqual({ users: { 't-a': 'h0', 't-b': 'h0', 't-c': 'h0' }, cutoffs: [] })
    // Held to the stored hash: the hash and a cutoff at now()
    expect(await run({ userId: 't-a', hash: 'h1', heldTo: 'h0' })).toEqual({ changed: true })
    expect(await state()).toEqual({ users: { 't-a': 'h1', 't-b': 'h0', 't-c': 'h0' }, cutoffs: [{ user_id: 't-a', now: true }] })
    // A reset moves an older cutoff forward, still one row
    await client.query(`update session_cutoffs set valid_after = now() - interval '1 day'`)
    expect(await run({ userId: 't-a', hash: 'h2' })).toEqual({ changed: true })
    expect(await state()).toEqual({ users: { 't-a': 'h2', 't-b': 'h0', 't-c': 'h0' }, cutoffs: [{ user_id: 't-a', now: true }] })
    // Someone who is not there
    expect(await run({ userId: 't-gone', hash: 'h1' })).toEqual({ changed: false })
    // The cutoff refused: the statement fails whole, and the password stays as it was
    await client.query('savepoint refused')
    await expect(run({ userId: 't-c', hash: 'h1' })).rejects.toThrow()
    await client.query('rollback to savepoint refused')
    expect((await state()).users['t-c']).toBe('h0')
  } finally {
    await client.query('rollback').catch(() => {})
    await client.end()
  }
})

// Before the page hydrates (here: never, JavaScript off) a submit is the browser's own. Every form with a password
// field posts, so the address never carries one. The values are obviously fake, never a real password.
test.describe('with JavaScript off', () => {
  test.use({ javaScriptEnabled: false })
  const FAKE = 'FAKE-not-a-password-123'

  /** Submits the page's form natively; the answer must be a page that echoes nothing typed, at an address with no query. */
  async function submitNatively(page: Page, button: string) {
    const [response] = await Promise.all([page.waitForResponse((r) => r.request().method() === 'POST'), page.getByRole('button', { name: button }).click()])
    await page.waitForLoadState()
    expect(response.request().url()).not.toContain('?')
    expect(new URL(page.url()).search).toBe('')
    expect(response.status()).toBe(200)
    // a yes or no, never the page's text: a failed assertion prints what it was given
    expect((await response.text()).includes(FAKE)).toBe(false)
  }

  test('the sign-in form posts: no password in the address', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('Email').fill('fake-person@example.com')
    await page.getByLabel('Password').fill(FAKE)
    await submitNatively(page, 'Sign in')
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible()
  })

  test('the change-password form posts: no password in the address, and nothing changes', async ({ page, context, baseURL }) => {
    await context.addCookies([await sessionCookie(creator, baseURL)])
    const before = String((await database()`select password from users where id = ${creator.id}`)[0].password)
    await page.goto('/account')
    await page.getByLabel('Current password').fill(FAKE)
    await page.getByLabel('New password').fill(`${FAKE}-new`)
    await page.getByLabel('New again').fill(`${FAKE}-new`)
    await submitNatively(page, 'Change password')
    await expect(page.getByRole('heading', { level: 1, name: 'Account' })).toBeVisible()
    expect(String((await database()`select password from users where id = ${creator.id}`)[0].password) === before).toBe(true)
  })
})
