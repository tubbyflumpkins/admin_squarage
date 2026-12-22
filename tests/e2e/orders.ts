import { readFileSync } from 'node:fs'
import { Client } from '@neondatabase/serverless'
import { expect, test, type Locator, type Page, type Response } from '@playwright/test'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { shortMonth, todayInStudio, type Day } from '@/kit/days'
import { parseMoney } from '@/kit/money'
import { buildTaskTitle, planBuildTasks, type BuildItem } from '@/orders/buildTasks'
import { ITEM_STATES, orderLabel, orderNumber } from '@/orders/order'
import { answerOf } from '../../scripts/e2eAnswer'
import { safePaths, tagsOnly } from '../../scripts/e2eTags'
import { deleteEventsTitled, deleteOrdersNamed, deleteTasksTitled, e2eDatabase as database, e2eDatabaseAddress } from './database'

// What the specs that make orders share (orders.spec.ts, schedule.spec.ts). Not a spec itself.
//
// Every order they make has a customer named "E2E orders: …", and every task and event a title starting the
// same. All are deleted after each test, pass or fail: the orders with their lines, their projects and those
// projects' tasks (deleteOrdersNamed), then any task or event left by title (an event outlives its project).
// The specs run one after another (one worker), so they share the prefix without taking each other's rows.
export const PREFIX = 'E2E orders: '
export async function cleanUp() {
  await deleteOrdersNamed(PREFIX)
  await deleteTasksTitled(PREFIX)
  await deleteEventsTitled(PREFIX)
}

// The two settings the paid tests set (the lead time, and who build tasks go to) are put back after each test
// as they were found before the spec ran: the row removed if there was none, its value restored if there was.
const SETTINGS = ['lead_time_days', 'build_owner_id'] as const
export async function readSetting(key: (typeof SETTINGS)[number]): Promise<string | null> {
  const [row] = await database()`select value from settings where key = ${key}`
  return row ? String(row.value) : null
}
export async function putSetting(key: (typeof SETTINGS)[number], value: string | null): Promise<void> {
  if (value === null) await database()`delete from settings where key = ${key}`
  else await database()`insert into settings (key, value) values (${key}, ${value}) on conflict (key) do update set value = excluded.value, updated_at = now()`
}

/** A spec's own rows out before it starts and after each test, and the two settings put back: call once, at the top of the spec. */
export function ownRows() {
  const settingsBefore: Record<string, string | null> = {}
  test.beforeAll(async () => {
    await cleanUp()
    for (const key of SETTINGS) settingsBefore[key] = await readSetting(key)
  })
  test.afterEach(async () => {
    await letGoOfHeldRows()
    await cleanUp()
    for (const key of SETTINGS) await putSetting(key, settingsBefore[key])
  })
}

/** A hydration error: React's own (418 and its kin), or the stream script failing to find its place ("parentNode"). */
const HYDRATION = /Minified React error #4(?:18|19|2[0-5])|[Hh]ydrat|reading 'parentNode'/

/**
 * Runs in the page before anything else. Keeps a short log of what was put into and taken out of <body> and <main>
 * while the page streamed in and React took it over: tag names, React's stream ids (S:1, B:0, P:1) and `hidden`
 * only, never text or an attribute's value, so no name can be in it. When the page reports a hydration error it
 * says the log once, as one more console error, so the failing test prints the evidence with the error. (By the
 * time React reports the error it has drawn the page again, so what was there before can only be told from a log.)
 */
const STREAM_LOG = `(() => {
  try {
    const log = [];
    const t0 = performance.now();
    const name = (n) => n.nodeType === 1 ? n.tagName.toLowerCase() + (/^((S|B|P):[0-9a-f]+|_R_)$/.test(n.id) ? '#' + n.id : '') + (n.hidden ? '[hidden]' : '') : n.nodeType === 8 ? '<!--' + (/^(\\$[?~!]?|\\/\\$|&|\\/&)$/.test(n.data) ? n.data : '') + '-->' : '#text';
    new MutationObserver((list) => {
      for (const m of list) {
        const at = m.target === document.body ? 'body' : m.target.nodeName === 'MAIN' ? 'main' : /^(S|B|P):/.test(m.target.id || '') ? name(m.target) : null;
        if (at === null || log.length >= 120) continue;
        const added = [...m.addedNodes].map(name), removed = [...m.removedNodes].map(name);
        log.push(Math.round(performance.now() - t0) + ' ' + at + (added.length ? ' +' + added.join(',').slice(0, 90) : '') + (removed.length ? ' -' + removed.join(',').slice(0, 90) : ''));
      }
    }).observe(document, { childList: true, subtree: true });
    let said = false;
    const say = (text) => {
      if (said || !${HYDRATION}.test(String(text))) return;
      said = true;
      const took = document.querySelector('main') && Object.keys(document.querySelector('main')).some((k) => k.startsWith('__react'));
      consoleError.call(console, '[stream log] at ' + Math.round(performance.now() - t0) + ' ms, ' + document.readyState + ', React ' + (took ? 'had' : 'had not') + ' taken <main>: ' + log.join(' ; '));
    };
    const consoleError = console.error;
    console.error = function (...args) { const out = consoleError.apply(this, args); try { say(args[0] && args[0].message || args[0]) } catch {} return out };
    window.addEventListener('error', (event) => { try { say(event.message) } catch {} });
  } catch {}
})()`

/**
 * The page's errors, collected while it runs, so a test can say there were none. A resource from another site
 * that fails to load is not the page's: Home draws the real quick links' site icons, and one can answer 404.
 *
 * A hydration error brings its evidence, as more entries: where the error was thrown (a script written into the
 * page, or a file), the page's own log of what streamed in (STREAM_LOG), and the shape of the document the server
 * sent for it (tagsOnly). Tag names and React's stream ids only: nothing here can print a name. The error is rare
 * and has only been seen with the machine under load (2026-12-20), so the next one must say what it was.
 */
export function errorsOf(page: Page): string[] {
  const errors: string[] = []
  void page.addInitScript(STREAM_LOG).catch(() => {})
  // The page's own documents as the server sent them, newest last
  const documents: Response[] = []
  page.on('response', (response) => {
    try {
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) documents.push(response)
    } catch {
      // a response with no frame (a worker's) is not a document
    }
  })
  let sentShown = false
  const evidence = (text: string) => {
    if (sentShown || !HYDRATION.test(text)) return
    sentShown = true
    const sent = documents.at(-1)
    if (sent) void sent.text().then((html) => errors.push(`[what the server sent, tags only] ${tagsOnly(html).slice(0, 6000)}`), () => {})
  }
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const from = message.location().url
    // The page's own stream log is said from a script this helper put in: it has no address of the site's
    if (!message.text().startsWith('[stream log]') && from && new URL(from).origin !== new URL(page.url()).origin) return
    // A console line or an error's text can name an address: a token page's path is a bearer, so only its route's words are kept (safePaths)
    errors.push(safePaths(message.text()))
    evidence(message.text())
  })
  page.on('pageerror', (error) => {
    errors.push(safePaths(error.message))
    // Where it was thrown: a frame at the page's own address is a script written into the page (React's stream scripts).
    // The address keeps its route's words only: a token page's path is a bearer (safePaths)
    if (HYDRATION.test(error.message)) errors.push(`[thrown at] ${(error.stack ?? '').split('\n').slice(1, 4).map((line) => safePaths(line.trim().replace(/https?:\/\/[^/\s)]+/g, ''))).join(' | ')}`)
    evidence(error.message)
  })
  return errors
}

// What the Numbers page says (numbers.spec.ts, and the orders spec's picked line)

/** A money figure as the page shows it, in cents. */
export function cents(text: string | null): number {
  const value = parseMoney((text ?? '').trim())
  expect(value, `an amount: ${text}`).not.toBeNull()
  return value!
}

/** This year's Revenue and Orders figures and this month's revenue bar on /orders/numbers. */
export async function readNumbers(page: Page) {
  const today = todayInStudio()
  const year = today.slice(0, 4)
  await page.goto(`/orders/numbers?year=${year}`)
  await expect(page.getByRole('navigation', { name: 'Year' }).getByRole('link', { name: year, exact: true })).toHaveAttribute('aria-current', 'page')
  // The figures are the page's first card; a Stat is its label, then its value
  const figures = page.locator('section').first()
  const stat = (label: string) => figures.getByText(label, { exact: true }).locator('xpath=following-sibling::span[1]').textContent()
  const bar = page.getByRole('figure', { name: `Revenue and expenses by month, ${year}` }).getByRole('img', { name: new RegExp(`^Revenue, ${shortMonth(Number(today.slice(5, 7)))}: `) })
  return {
    revenue: cents(await stat('Revenue')),
    orders: Number(await stat('Orders')),
    bar: cents((await bar.getAttribute('aria-label'))!.split(': ')[1]),
  }
}

/** The card on the page with this title. */
/**
 * A row's two tags on the Orders list, each a pill that opens a menu (the kit's PillMenu): the order's status and
 * its money. Named for what it is of, then what it holds: "Status of order #0102: Built".
 */
export const statusPill = (scope: Page | Locator, number: number) => scope.getByRole('button', { name: new RegExp(`^Status of order ${orderNumber(number)}: `) })
export const paymentPill = (scope: Page | Locator, number: number) => scope.getByRole('button', { name: new RegExp(`^Payment of order ${orderNumber(number)}: `) })
/** Opens a pill's menu and picks the choice with exactly this label ("Shipped..." where it asks first). */
export async function pickFrom(page: Page, pill: Locator, label: string) {
  await pill.click()
  await page.getByRole('menuitemradio', { name: label, exact: true }).click()
}

export const card = (page: Page, title: string) => page.locator('section', { has: page.getByRole('heading', { level: 3, name: title, exact: true }) })

/**
 * Calls a server action the way the page's own code does (a POST to a page with the action's id in
 * `Next-Action`), as whoever the context's cookie names, and hands back the action's own answer and nothing
 * else: `{"ok":…,"message":…,"fields":…}` as text, so `toContain('"ok":true')` and `toContain('That order is gone.')`
 * read as they look. With `{ data: true }` the answer's `data` too: only where it holds nothing but the test's own
 * values. The id is read from the build the run is serving (scripts/e2e-server.ts builds into .next-e2e), by its
 * file (as the manifest names it, relative to src/) and its export name.
 *
 * Never the whole text the server sent: that carries the page the action was posted to, drawn again, with the
 * tests' database's real rows, and a failed assertion prints what it was given (scripts/e2eAnswer.ts). A text
 * that cannot be read as an answer comes back as `{"unread":true,"length":n}`.
 */
export async function callAction(page: Page, baseURL: string | undefined, at: string, file: string, name: string, input: unknown, keep: { data?: boolean } = {}): Promise<string> {
  const manifest = JSON.parse(readFileSync('.next-e2e/server/server-reference-manifest.json', 'utf8')) as {
    node: Record<string, { filename?: string; exportedName?: string }>
  }
  const id = Object.entries(manifest.node).find(([, action]) => action.filename === file && action.exportedName === name)?.[0]
  if (!id) throw new Error(`No server action ${name} in ${file} in the build`)
  const response = await page.request.post(at, {
    headers: { 'Next-Action': id, 'Content-Type': 'text/plain;charset=UTF-8', Accept: 'text/x-component', Origin: baseURL ?? '' },
    data: JSON.stringify([input]),
    maxRedirects: 0,
  })
  return answerOf(await response.text(), keep)
}

/**
 * An order made straight in the tests' database: its project, then the order, then the project named with
 * `orderLabel` from the number the database gave it (the app does that last step in SQL, in one transaction).
 */
export async function makeOrder(customerName: string): Promise<{ id: string; projectId: string; number: number }> {
  const sql = database()
  const id = crypto.randomUUID()
  const projectId = crypto.randomUUID()
  await sql.transaction([
    sql`insert into projects (id, name) values (${projectId}, '')`,
    sql`insert into orders (id, source, customer_name, placed_day, project_id) values (${id}, 'manual', ${customerName}, ${todayInStudio()}, ${projectId})`,
  ])
  const number = Number((await sql`select number from orders where id = ${id}`)[0].number)
  await sql`update projects set name = ${orderLabel(number, customerName)} where id = ${projectId}`
  return { id, projectId, number }
}

/** Two lines on an order, straight in the tests' database: one Chuck, four Mateo chairs. Their ids, in that order. */
export async function addTwoLines(orderId: string): Promise<[string, string]> {
  const [first, second] = [crypto.randomUUID(), crypto.randomUUID()]
  await database()`insert into order_items (id, order_id, position, title, quantity, unit_cents) values
    (${first}, ${orderId}, 0, ${`${PREFIX}Chuck`}, 1, 45000), (${second}, ${orderId}, 1, ${`${PREFIX}Mateo chair`}, 4, 20000)`
  return [first, second]
}
export const CHUCK_TASK = `Build ${PREFIX}Chuck`
export const CHAIRS_TASK = `Build 4 × ${PREFIX}Mateo chair`

/** Each line of the order in its order, with its build task if it has one. */
export const linesOf = (orderId: string) => database()`
  select i.state, i.from_stock, t.id as task, t.title, t.due_day::text as due, t.owner_id as owner, t.project_id as project, t.completed_at is not null as done
  from order_items i left join tasks t on t.id = i.task_id where i.order_id = ${orderId} order by i.position`
/** Every task in the order's project, by title. */
export const tasksIn = (projectId: string) => database()`select title, due_day::text as due, completed_at is not null as done from tasks where project_id = ${projectId} order by title`
export const paidOf = async (orderId: string) => (await database()`select paid_day::text as paid, paid_via as via, due_day::text as due, cancelled_at is not null as cancelled from orders where id = ${orderId}`)[0]

// The transactions themselves, straight at the tests' database. An order write is one batch (orderWrite): the
// order's row locked, the action's guarded statement, the build tasks reconciled from the rows as they are.
// Nothing in a batch comes from a read taken before it. So two of them sent in either order are everything two
// racing actions can do, and that holds only because of the lock: it makes one batch wait for the other to
// commit, where without it their statements could interleave. Sending two at once does not force that
// interleave, so no test of that kind fails when the lock is taken out. The held-lock tests in
// schedule.spec.ts are the ones that do: they hold the order's row on a session of their own (whileOrderLocked,
// below) and show a write waiting on it.

const dialect = new PgDialect()
/** One transaction of these statements, as the actions' batch sends them. Each statement's rows. */
export function send(statements: SQL[]) {
  const sql = database()
  return sql.transaction(
    statements.map((statement) => {
      const query = dialect.sqlToQuery(statement)
      return sql.query(query.sql, query.params)
    }),
  )
}

export type StoredLine = BuildItem & { taskTitle: string | null; taskDue: Day | null; taskOwner: string | null }
export type StoredOrder = { paid: boolean; cancelled: boolean; dueDay: Day | null; items: StoredLine[]; tasks: number }
/** The order as planBuildTasks reads it, each line with its task as stored, and how many tasks its project holds. */
export async function storedOrder(orderId: string): Promise<StoredOrder> {
  const sql = database()
  const [order] = await sql`
    select o.paid_day is not null as paid, o.cancelled_at is not null as cancelled, o.due_day::text as due,
      (select count(*)::int from tasks t where t.project_id = o.project_id) as tasks
    from orders o where o.id = ${orderId}`
  const lines = await sql`
    select i.id, i.title, i.quantity, i.from_stock, i.state, i.task_id, t.completed_at is null as open,
      t.title as task_title, t.due_day::text as task_due, t.owner_id as task_owner
    from order_items i left join tasks t on t.id = i.task_id where i.order_id = ${orderId} order by i.position, i.id`
  return {
    paid: order.paid,
    cancelled: order.cancelled,
    dueDay: order.due,
    tasks: order.tasks,
    items: lines.map((line) => ({
      id: line.id,
      title: line.title,
      quantity: line.quantity,
      fromStock: line.from_stock,
      state: line.state,
      taskId: line.task_id,
      taskOpen: line.task_id === null ? null : line.open,
      taskTitle: line.task_title,
      taskDue: line.task_due,
      taskOwner: line.task_owner,
    })),
  }
}
/**
 * The order's build tasks are what the rule says: planBuildTasks has nothing to make or remove, every open build
 * task is titled for its line as stored and due on the order's day, and the project holds no task a line does
 * not point at.
 */
export function expectSettled(order: StoredOrder) {
  expect(planBuildTasks(order)).toEqual({ create: [], remove: [] })
  for (const item of order.items) if (item.taskOpen) expect([item.taskTitle, item.taskDue]).toEqual([buildTaskTitle(item), order.dueDay])
  expect(order.tasks).toBe(order.items.filter((item) => item.taskId !== null).length)
}


// A line of every shape: from stock or not, in each state, with no task, an open one, a finished one
export const SHAPES = [false, true].flatMap((fromStock) => ITEM_STATES.flatMap((state) => (['none', 'open', 'done'] as const).map((task) => ({ fromStock, state, task }))))
/** Puts `sets` lines of every shape on the order, in SHAPES' order, one of it or four by turns, each task in the order's project. */
export async function addShapedLines(order: { id: string; projectId: string }, sets = 1) {
  const sql = database()
  const lines = Array.from({ length: sets }, () => SHAPES).flat().map((shape, position) => ({
    id: crypto.randomUUID(),
    position,
    title: `${PREFIX}${position} ${shape.state} ${shape.fromStock ? 'stock' : 'made'} ${shape.task}`,
    quantity: position % 2 === 0 ? 1 : 4,
    from_stock: shape.fromStock,
    state: shape.state,
    task_id: shape.task === 'none' ? null : crypto.randomUUID(),
    done: shape.task === 'done',
  }))
  const tasks = lines.filter((line) => line.task_id !== null).map((line) => ({ id: line.task_id, title: `${PREFIX}as it was ${line.position}`, done: line.done }))
  await sql.query(
    `insert into tasks (id, title, project_id, due_day, completed_at)
     select x.id, x.title, $2, '2026-01-01', case when x.done then now() end from jsonb_to_recordset($1::jsonb) as x(id text, title text, done boolean)`,
    [JSON.stringify(tasks), order.projectId],
  )
  await sql.query(
    `insert into order_items (id, order_id, position, title, quantity, unit_cents, from_stock, state, task_id)
     select x.id, $2, x.position, x.title, x.quantity, 100, x.from_stock, x.state, x.task_id
     from jsonb_to_recordset($1::jsonb) as x(id text, position int, title text, quantity int, from_stock boolean, state text, task_id text)`,
    [JSON.stringify(lines), order.id],
  )
}

// Sessions holding a row locked (holdRow: an order's, or a catalog product's). A test that is cut off by its time
// limit never reaches its finally, and a row still held would make the clean-up after it wait: so ownRows (and
// the catalog spec's clean-up) close any left open first, through letGoOfHeldRows.
const holders = new Set<Client>()
export async function letGoOfHeldRows() {
  for (const holder of [...holders]) {
    holders.delete(holder)
    // closing the session ends its transaction, and with it the lock
    await holder.end().catch(() => {})
  }
}

/** The tables whose row a write locks first: an order (orderWrite), a catalog product (the catalog's statements). */
export type HeldTable = 'orders' | 'catalog_products'

/**
 * Locks the row in a transaction on a session of the test's own (the Neon driver's Client over a WebSocket: the
 * HTTP client cannot hold a transaction open). Hands back what lets it go (letting go twice is fine) and the
 * database's own number for the backend that holds the row, read inside the transaction, so a waiter can be
 * told to be waiting on this holder and nobody else.
 */
export async function holdRow(table: HeldTable, id: string): Promise<{ letGo: () => Promise<void>; pid: number }> {
  const holder = new Client({ connectionString: e2eDatabaseAddress() })
  holder.on('error', () => {}) // a dropped socket shows up as the failed query below
  await holder.connect()
  holders.add(holder)
  await holder.query('begin')
  const held = await holder.query(`select pg_backend_pid() as pid from ${table} where id = $1 for update`, [id])
  expect(held.rows, 'the row to hold').toHaveLength(1)
  const letGo = async () => {
    if (!holders.delete(holder)) return
    await holder.query('commit').catch(() => {})
    await holder.end().catch(() => {})
  }
  return { letGo, pid: Number(held.rows[0].pid) }
}

/** Locks the order's row (holdRow). */
export const holdOrder = (orderId: string) => holdRow('orders', orderId)

/**
 * Runs `write` while the row is held locked (holdRow). It waits until the database shows `waiters` backends
 * blocked by the holder itself (pg_blocking_pids names the holder's backend: not any statement waiting on any
 * lock), hands that moment to `whileHeld` (the write has not landed: say so), then lets the row go and hands
 * back what the write answered. A write that never waits, because it takes no lock on the row, is never
 * blocked by the holder, and the poll fails: that is the test. Give the test more than the poll's 20 seconds
 * (test.setTimeout), so the poll is what reports. With `waiters` 2 and two writes in `write`, both are stopped
 * at the row before either runs: let go, they run one after the other, in whichever order the database picks.
 */
export async function whileRowLocked<T>(
  table: HeldTable,
  id: string,
  write: () => Promise<T>,
  whileHeld: (settled: () => boolean) => Promise<void>,
  waiters = 1,
): Promise<T> {
  const { letGo, pid: holder } = await holdRow(table, id)
  try {
    let settled = false
    const pending = write().then(
      (value) => ((settled = true), { value }),
      (error: unknown) => ((settled = true), { error }),
    )
    // Backends waiting on a lock the holder's backend has: the writes, stopped at this row. A second writer
    // queues behind the first one waiting (Postgres hands the row's tuple lock to the first in line), so it is
    // counted when it waits on a backend that itself waits on the holder
    const waiting = async () =>
      Number(
        (
          await database()`
            select count(*)::int as waiting from pg_stat_activity a
            where a.wait_event_type = 'Lock' and (
              ${holder}::int = any(pg_blocking_pids(a.pid))
              or exists (select 1 from unnest(pg_blocking_pids(a.pid)) as b(pid) where ${holder}::int = any(pg_blocking_pids(b.pid)))
            )`
        )[0].waiting,
      )
    await expect.poll(waiting, { message: `${waiters} write(s) waiting on the row's lock`, timeout: 20_000 }).toBeGreaterThanOrEqual(waiters)
    await whileHeld(() => settled)
    await letGo()
    const outcome = await pending
    if ('error' in outcome) throw outcome.error
    return outcome.value
  } finally {
    await letGo()
  }
}

/** Runs `write` while the order's row is held locked (whileRowLocked). */
export function whileOrderLocked<T>(orderId: string, write: () => Promise<T>, whileHeld: (settled: () => boolean) => Promise<void>): Promise<T> {
  return whileRowLocked('orders', orderId, write, whileHeld)
}
