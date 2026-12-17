import { neon } from '@neondatabase/serverless'
import { e2eDatabaseUrl } from '../../scripts/e2eDatabase'

/**
 * The tests' own database's address (E2E_DATABASE_URL, from .env.local), only if E2E_ALLOWED_DB_HOST names it
 * and it is not the copy; otherwise this throws. A spec never reads DATABASE_URL: that is the copy.
 */
export function e2eDatabaseAddress(): string {
  return e2eDatabaseUrl({ E2E_DATABASE_URL: process.env.E2E_DATABASE_URL, E2E_ALLOWED_DB_HOST: process.env.E2E_ALLOWED_DB_HOST, DATABASE_URL: process.env.DATABASE_URL })
}

/** The tests' own database (see e2eDatabaseAddress); otherwise this throws. */
export function e2eDatabase() {
  return neon(e2eDatabaseAddress())
}

/**
 * Deletes the tasks whose title starts with `prefix`: one spec's own, so specs running side by side never
 * delete each other's. The prefix must start "E2E " and should name the spec ("E2E tasks: ").
 */
export async function deleteTasksTitled(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteTasksTitled needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from tasks where left(title, length(${prefix})) = ${prefix}`
}

/**
 * Deletes the projects whose name starts with `prefix`: one spec's own. Their tasks and links go with them
 * (the foreign keys cascade). The prefix must start "E2E " and should name the spec ("E2E projects: ").
 */
export async function deleteProjectsNamed(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteProjectsNamed needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from projects where left(name, length(${prefix})) = ${prefix}`
}

/** Deletes the events whose title starts with `prefix`: one spec's own. The prefix must start "E2E " and should name the spec. */
export async function deleteEventsTitled(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteEventsTitled needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from events where left(title, length(${prefix})) = ${prefix}`
}

/**
 * Deletes the quick links whose name starts with `prefix`, one spec's own, and closes the gap they leave the
 * way removeLink does (only rows whose number changes are written). A spec's link moved up and then deleted
 * here, after a failed run, so leaves the other links numbered as they were. The prefix must start "E2E ".
 */
export async function deleteQuickLinksNamed(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteQuickLinksNamed needs a spec prefix starting "E2E "')
  await e2eDatabase()`
    with gone as (delete from quick_links where left(name, length(${prefix})) = ${prefix} returning id)
    update quick_links q set order_index = kept.position
    from (
      select id, (row_number() over (order by order_index, created_at, id) - 1)::int as position
      from quick_links where left(name, length(${prefix})) <> ${prefix}
    ) kept
    where q.id = kept.id and q.order_index <> kept.position and exists (select 1 from gone)
  `
}

/** Deletes the notes whose title starts with `prefix`: one spec's own, whoever owns them. The prefix must start "E2E ". */
export async function deleteNotesTitled(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteNotesTitled needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from notes where left(title, length(${prefix})) = ${prefix}`
}

/**
 * Deletes the expenses whose name starts with `prefix`: one spec's own. The other expenses are the studio's real
 * ones and are never touched. The prefix must start "E2E ".
 */
export async function deleteExpensesNamed(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteExpensesNamed needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from expenses where left(name, length(${prefix})) = ${prefix}`
}

/** Deletes the categories and paid-by names that start with `prefix`: one spec's own. The prefix must start "E2E ". */
export async function deleteExpenseLookupsNamed(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteExpenseLookupsNamed needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from expense_categories where left(name, length(${prefix})) = ${prefix}`
  await e2eDatabase()`delete from expense_paid_by where left(name, length(${prefix})) = ${prefix}`
}

/**
 * Deletes the orders whose customer's name starts with `prefix`: one spec's own. In one statement, in the order
 * the foreign keys allow: the orders first (their lines go with them), then the projects they owned (whose
 * tasks and links go with those). The prefix must start "E2E " and should name the spec ("E2E orders: ").
 */
export async function deleteOrdersNamed(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteOrdersNamed needs a spec prefix starting "E2E "')
  await e2eDatabase()`
    with gone as (delete from orders where left(customer_name, length(${prefix})) = ${prefix} returning project_id)
    delete from projects where id in (select project_id from gone)
  `
}

/** What every old-tracker row the sales carry-over's spec invents starts its id with. */
export const E2E_SALE = 'e2e-sale-'

/**
 * Deletes what the sales carry-over's spec put in the old tracker's tables (rows whose id starts `e2e-sale-`,
 * the only ones a test ever writes there) and everything carried from them: the orders first (their lines go
 * with them), then the projects they owned (whose tasks go with those), then the old rows, children first.
 */
export async function deleteE2ESales(): Promise<void> {
  const sql = e2eDatabase()
  const n = E2E_SALE.length
  await sql.transaction([
    sql`with gone as (delete from orders where left(legacy_sale_id, ${n}) = ${E2E_SALE} returning project_id)
        delete from projects where id in (select project_id from gone)`,
    sql`delete from sale_subtasks where left(sale_id, ${n}) = ${E2E_SALE}`,
    sql`delete from sales where left(id, ${n}) = ${E2E_SALE}`,
    sql`delete from products where left(id, ${n}) = ${E2E_SALE}`,
    sql`delete from collections where left(id, ${n}) = ${E2E_SALE}`,
    sql`delete from sale_channels where left(id, ${n}) = ${E2E_SALE}`,
  ])
}

/**
 * Deletes the user with this email: a spec's own person, never a real one. The email must be an
 * `e2e-…@example.com` address other than the run's two session users (tests/e2e/users.ts removes those).
 */
export async function deleteE2EUserEmailed(email: string): Promise<void> {
  if (!/^e2e-[a-z0-9-]+@example\.com$/.test(email) || email === 'e2e-admin@example.com' || email === 'e2e-creator@example.com') {
    throw new Error('deleteE2EUserEmailed takes a spec person\'s e2e-…@example.com address only')
  }
  await e2eDatabase()`delete from users where lower(email) = ${email} and left(name, 4) = 'E2E '`
}

/**
 * Deletes the catalog products whose title starts with `prefix`: one spec's own. Their variants and photo rows
 * go with them (the foreign keys cascade), and an order line that pointed at one keeps its own words. The prefix
 * must start "E2E " and should name the spec ("E2E catalog: ").
 */
export async function deleteProductsNamed(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteProductsNamed needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from catalog_products where left(title, length(${prefix})) = ${prefix}`
}

/**
 * Deletes the catalog collections whose title starts with `prefix` or whose handle starts with `handlePrefix`:
 * one spec's own (a collection renamed by a test keeps one or the other). A collection still holding a product
 * is refused by the database, so delete the spec's products first (deleteProductsNamed). The prefix must start
 * "E2E " and the handle prefix "e2e-".
 */
export async function deleteCollectionsNamed(prefix: string, handlePrefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteCollectionsNamed needs a spec prefix starting "E2E "')
  if (!handlePrefix.startsWith('e2e-') || handlePrefix.length <= 'e2e-'.length) throw new Error('deleteCollectionsNamed needs a handle prefix starting "e2e-"')
  await e2eDatabase()`
    delete from catalog_collections
    where left(title, length(${prefix})) = ${prefix} or left(handle, length(${handlePrefix})) = ${handlePrefix}
  `
}

/** What the id of the one labs design a test invents starts with (the catalog spec's, in `labs_designs`). */
export const E2E_DESIGN = 'design-e2e-catalog-'

/**
 * Invents a saved labs design on the tests' own database, for the catalog spec: the only write any test makes
 * to labs' `labs_designs`, and only through e2eDatabase (which refuses any database but the tests'). Its id
 * starts `design-e2e-catalog-`, its name `E2E catalog: `, its drawing is a tiny SVG; deleteE2EDesigns removes it.
 */
export async function insertE2EDesign(): Promise<{ id: string; name: string }> {
  const tag = crypto.randomUUID().slice(0, 8)
  const design = { id: `${E2E_DESIGN}${tag}`, name: `E2E catalog: Invented chair ${tag}` }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M1 1 L9 9" stroke="#2C2C2C"/></svg>'
  await e2eDatabase()`
    insert into labs_designs (id, name, shelf_type, collection, variant, params, svg_preview)
    values (${design.id}, ${design.name}, 'chair', 'pose', 'chair', '{}'::jsonb, ${svg})
  `
  return design
}

/** Deletes the catalog spec's invented labs designs (ids starting `design-e2e-catalog-`) from the tests' own database. */
export async function deleteE2EDesigns(): Promise<void> {
  await e2eDatabase()`delete from labs_designs where left(id, ${E2E_DESIGN.length}) = ${E2E_DESIGN}`
}

/** What the id of every labs customer link a test invents starts with (labs' `shared_designs`, the orders spec's). */
export const E2E_LINK = 'shr_e2e'
/** What the customer name of every invented link, and so of the order made from it, starts with. */
export const LINKS_PREFIX = 'E2E links: '

/** One invented option of a labs link, as labs would store it: paid, by hand (no Shopify order), unless said. */
export type E2ELink = {
  id: string
  token: string
  optionNumber?: number
  status?: 'open' | 'paid' | 'revoked'
  customerName: string
  priceCents: number
  shippingCents?: number | null
  variant: 'standard' | 'corner' | 'console' | 'materials'
  finish: string
  render?: unknown
  /** Labs' paid day, as labs stores it: a UTC wall time in a timestamp without a zone. */
  paidAt?: string | null
}

/**
 * Invents an option of a labs customer link on the tests' own database: the only write any test makes to labs'
 * `shared_designs`, and only through e2eDatabase (which refuses any database but the tests'). Its id must start
 * `shr_e2e` and its customer `E2E links: `; deleteE2ELinks removes it.
 */
export async function insertE2ELink(link: E2ELink): Promise<void> {
  if (!link.id.startsWith(E2E_LINK) || !link.customerName.startsWith(LINKS_PREFIX)) throw new Error('An invented link needs an shr_e2e id and an E2E links: name')
  const render = JSON.stringify(link.render ?? {})
  await e2eDatabase()`
    insert into shared_designs (id, token, option_number, status, customer_name, price_cents, shipping_cents, variant, finish, design, render, paid_at)
    values (${link.id}, ${link.token}, ${link.optionNumber ?? 1}, ${link.status ?? 'paid'}, ${link.customerName}, ${link.priceCents},
      ${link.shippingCents ?? null}, ${link.variant}, ${link.finish}, '{}'::jsonb, ${render}::jsonb, ${link.paidAt === undefined ? '2026-12-02 20:00:00' : link.paidAt})
  `
}

/**
 * Deletes what the links tests made on the tests' own database: the orders made from invented links (named
 * `E2E links: `, with their projects, whose tasks go with them), then the invented links (ids starting `shr_e2e`).
 */
export async function deleteE2ELinks(): Promise<void> {
  await deleteOrdersNamed(LINKS_PREFIX)
  await e2eDatabase()`delete from shared_designs where left(id, ${E2E_LINK.length}) = ${E2E_LINK}`
}
