/**
 * The database side of the Shopify import: what the catalog already holds, and the one-transaction write. Its
 * own module so the run stays testable without a database. It takes its connection from the caller and never
 * loads the app's own client, so a test can hand it the tests' database.
 */
import { neon, type NeonQueryFunction } from '@neondatabase/serverless'
import { SHOPIFY_PHOTO_HOST } from '@/catalog/shopifyImport'
import type { AddedCounts, Existing, ImportBatch, ImportDeps } from './importShopify'
import { RunnerError, databaseLabel } from './migrations'

type Sql = NeonQueryFunction<false, false>

/**
 * Every product's handle and Shopify id, the collections' handles, the Shopify ids of the photos already here,
 * and how many products have imported photos that are links to Shopify's CDN (a `--link` preview). Reads only.
 */
export async function readExisting(sql: Sql): Promise<Existing> {
  const linkPrefix = `https://${SHOPIFY_PHOTO_HOST}/`
  const [products, collections, photos, links] = await Promise.all([
    sql`select handle, shopify_id from catalog_products`,
    sql`select handle from catalog_collections`,
    sql`select shopify_id from catalog_photos where shopify_id is not null`,
    sql`select count(distinct product_id)::int as n from catalog_photos
      where shopify_id is not null and left(url, ${linkPrefix.length}) = ${linkPrefix}`,
  ])
  return {
    products: products.map((p) => ({ handle: String(p.handle), shopifyId: p.shopify_id === null ? null : String(p.shopify_id) })),
    collectionHandles: new Set(collections.map((c) => String(c.handle))),
    photoIds: new Set(photos.map((p) => String(p.shopify_id))),
    linkedProducts: Number(links[0]?.n ?? 0),
  }
}

/** How many rows the statements from `from` to `to` returned: the rows those inserts added. */
function added(results: unknown[], from: number, to: number): number {
  return results.slice(from, to).reduce<number>((n, r) => n + (Array.isArray(r) ? r.length : 0), 0)
}

/**
 * Writes the batch in one non-interactive transaction over HTTP: every row lands, or none does. Collections
 * first (`on conflict (handle) do nothing`), each placed last; then each product (`on conflict (shopify_id) do
 * nothing`), placed last, in its collection found by handle; then its variants and photos (`on conflict
 * (shopify_id) do nothing`), each finding its product, and a photo its variant, by Shopify id. So a row imported
 * meanwhile is left as it is, and a variant or photo joins the product with that Shopify id whichever run made
 * it. A handle taken meanwhile by another product fails the whole batch. Answers what was added.
 */
export async function insertCatalog(sql: Sql, batch: ImportBatch): Promise<AddedCounts> {
  const collections = batch.collections.map((c) => sql`
    insert into catalog_collections (id, handle, title, position)
    values (${crypto.randomUUID()}, ${c.handle}, ${c.title}, (select coalesce(max(position), -1) + 1 from catalog_collections))
    on conflict (handle) do nothing
    returning id`)
  const products = batch.products.map(({ product: p, collection }) => sql`
    insert into catalog_products (id, handle, title, description, size_text, product_type, tags, collection_id, option_names, design_id, on_website, position, shopify_id)
    values (${crypto.randomUUID()}, ${p.handle}, ${p.title}, ${p.description}, ${p.sizeText}, ${p.productType}, ${JSON.stringify(p.tags)}::jsonb,
      (select id from catalog_collections where handle = ${collection?.handle ?? null}::varchar), ${JSON.stringify(p.optionNames)}::jsonb, ${p.designId}::varchar,
      ${p.onWebsite}, (select coalesce(max(position), -1) + 1 from catalog_products), ${p.shopifyId})
    on conflict (shopify_id) do nothing
    returning id`)
  const variants = batch.products.flatMap(({ product, variants: rows }) => rows.map((v) => sql`
    insert into catalog_variants (id, product_id, position, option_values, price_cents, weight_lb, for_sale, shopify_id)
    select ${crypto.randomUUID()}, p.id, ${v.position}::int, ${JSON.stringify(v.optionValues)}::jsonb, ${v.priceCents}::int, ${v.weightLb}::int, ${v.forSale}, ${v.shopifyId}
    from catalog_products p where p.shopify_id = ${product.shopifyId}
    on conflict (shopify_id) do nothing
    returning id`))
  const photos = batch.products.flatMap(({ product, photos: rows }) => rows.map((ph) => sql`
    insert into catalog_photos (id, product_id, position, url, pathname, alt, width, height, content_type, bytes, is_dimensions, variant_id, shopify_id)
    select ${crypto.randomUUID()}, p.id, ${ph.position}::int, ${ph.stored.url}, ${ph.stored.pathname}, ${ph.alt}, ${ph.width}::int, ${ph.height}::int,
      ${ph.stored.contentType}, ${ph.stored.bytes}::int, ${ph.isDimensions},
      (select v.id from catalog_variants v where v.shopify_id = ${ph.variantShopifyId}::varchar), ${ph.shopifyId}
    from catalog_products p where p.shopify_id = ${product.shopifyId}
    on conflict (shopify_id) do nothing
    returning id`))
  const results = await sql.transaction([...collections, ...products, ...variants, ...photos])
  const ends = [collections.length, collections.length + products.length, collections.length + products.length + variants.length, results.length]
  return {
    collections: added(results, 0, ends[0]),
    products: added(results, ends[0], ends[1]),
    variants: added(results, ends[1], ends[2]),
    photos: added(results, ends[2], ends[3]),
  }
}

/** The import's database dependencies for a connection string. */
export function importDatabaseDeps(url: string | undefined): Pick<ImportDeps, 'hostLabel' | 'readExisting' | 'insertAll'> {
  const sql = url ? neon(url) : null
  const database = () => {
    if (!sql) throw new RunnerError('No database.')
    return sql
  }
  return { hostLabel: databaseLabel(url), readExisting: () => readExisting(database()), insertAll: (batch) => insertCatalog(database(), batch) }
}
