import { PgDialect } from 'drizzle-orm/pg-core'
import { linkFingerprint } from '@/store/link'
import { linkRowOf, linkRowsStatement } from '@/store/linkRows'
import { e2eDatabase as database } from './database'

// Invented labs custom links for the specs that pay or start one (checkout-link.spec.ts, paidLink.spec.ts), on the
// tests' own database only (e2eDatabase refuses any other): the only writes any test makes to labs' `shared_designs`.
// A spec names its own customer-name prefix ("E2E paidlink: ", starting "E2E ") and its ids start `shr_e2elink_`.
// Not a spec itself. Nothing here ever touches the copy.

export const LINK_ID = 'shr_e2elink_'

export type InventedOption = {
  prefix: string
  token: string
  option?: number
  status?: 'open' | 'paid' | 'revoked'
  priceCents?: number
  shippingCents?: number | null
  variant?: 'standard' | 'corner' | 'console' | 'materials'
  finish?: string
  designName?: string
  render?: unknown
  shipsLikeVariantId?: string | null
  customerEmail?: string | null
}

/** A token the way labs makes one: 22 url-safe characters. */
export const newToken = (): string => crypto.randomUUID().replace(/-/g, '').slice(0, 22)

/** Invents one option of a link: a console in Walnut at $1,200 with shipping calculated, unless said. */
export async function insertOption(over: InventedOption): Promise<{ id: string; token: string; option: number }> {
  if (!over.prefix.startsWith('E2E ')) throw new Error('An invented link needs a customer name starting "E2E "')
  const option = over.option ?? 1
  const id = `${LINK_ID}${crypto.randomUUID().replace(/-/g, '')}`
  const variant = over.variant ?? 'console'
  const render = JSON.stringify(over.render ?? (variant === 'materials' ? { version: 1, title: 'Birch', items: [{ description: `${over.prefix}Sheet`, quantity: 5, unitCents: 5_000 }], sheet: null, delivery: 'none' } : { width: 48 }))
  const price = over.priceCents ?? (variant === 'materials' ? 25_000 : 120_000)
  await database()`
    insert into shared_designs (id, token, option_number, status, customer_name, customer_email, price_cents, shipping_cents, variant, finish, design, render, ships_like_variant_id)
    values (${id}, ${over.token}, ${option}, ${over.status ?? 'open'}, ${`${over.prefix}Link Customer`}, ${over.customerEmail === undefined ? 'invented.link.customer@example.com' : over.customerEmail}, ${price},
      ${over.shippingCents === undefined ? null : over.shippingCents}, ${variant}, ${over.finish ?? 'Walnut'}, ${JSON.stringify({ name: over.designName ?? `${over.prefix}Tall Wave` })}::jsonb, ${render}::jsonb, ${over.shipsLikeVariantId ?? null})`
  return { id, token: over.token, option }
}

/** The link's fingerprint as the server computes it: its rows read by the server's own statement, then hashed. */
export async function fingerprintOf(token: string, option = 1): Promise<string> {
  const { sql, params } = new PgDialect().sqlToQuery(linkRowsStatement(token))
  const rows = (await database().query(sql, params)).flatMap((found) => linkRowOf(found) ?? [])
  const row = rows.find((one) => one.optionNumber === option)
  if (!row) throw new Error('No such invented option.')
  return linkFingerprint(row)
}

/**
 * Deletes what a spec made for its links: the orders that hold the tokens (with their projects, whose tasks go with
 * them), the checkouts of the tokens, and the invented options (ids `shr_e2elink_…` of this customer prefix). Safe to run twice.
 */
export async function deleteLinks(prefix: string, tokens: readonly string[]): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteLinks needs a spec prefix starting "E2E "')
  const sql = database()
  await sql`
    with gone as (delete from orders where share_token = any(${[...tokens]}::text[]) or left(customer_name, length(${prefix})) = ${prefix} returning project_id)
    delete from projects where id in (select project_id from gone)`
  await sql`delete from checkouts where share_token = any(${[...tokens]}::text[])`
  await sql`delete from shared_designs where left(id, ${LINK_ID.length}) = ${LINK_ID} and left(customer_name, length(${prefix})) = ${prefix}`
}
