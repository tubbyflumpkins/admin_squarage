/**
 * The body of `scripts/import-shopify.ts`: the one-time import of the studio's Shopify catalog into the
 * catalog's tables, each photo copied into the photo store. Shopify, the photo fetch, the store and the database
 * are handed in, so a test stands them in. Prints the database's label first; a dry run unless `--apply`, which
 * must name the database (`--host <label>`).
 *
 * A dry run reads Shopify, reads which products are already here, prints one line a product and the totals,
 * and sends one HEAD a photo still to copy to total the bytes. Nothing else leaves the machine and nothing is
 * written. An apply fetches and puts each photo not yet here, one at a time, then writes every row in one
 * transaction. It never prints the store's address or its token, and names a photo by its file name only.
 */
import { MAX_PHOTO_BYTES, PHOTO_TYPES } from '@/catalog/rules'
import {
  CONTENT_TYPE,
  ImportProblem,
  SHOPIFY_PHOTO_HOST,
  mapShopifyCollection,
  mapShopifyProduct,
  type NewCatalogProduct,
  type NewImportPhoto,
  type ShopifyCollection,
  type ShopifyImage,
  type ShopifyProduct,
  type ShopifyVariant,
} from '@/catalog/shopifyImport'
import type { ConnectionSource } from './carryOver'
import { RunnerError, requireHostForApply, safeErrorLine } from './migrations'

/** The website's pinned Storefront API version. */
export const SHOPIFY_API_VERSION = '2026-01'

/** Shopify's catalog as the Storefront API lists it: collections in order, each with its products' ids in order. */
export type StorefrontCatalog = {
  collections: (ShopifyCollection & { productIds: string[] })[]
  products: ShopifyProduct[]
}

/** What the catalog already holds, as far as the import cares. */
export type Existing = {
  /** Every product's handle, with its Shopify id, or null for one made here. */
  products: { handle: string; shopifyId: string | null }[]
  collectionHandles: Set<string>
  /** The Shopify ids of the photos already in `catalog_photos`. */
  photoIds: Set<string>
  /** How many products have photos imported as links (`--link`): rows on Shopify's CDN, not in the store. */
  linkedProducts: number
}

export type ImportLine = {
  handle: string
  outcome: 'import' | 'already imported'
  detail: string
  /** Set only for a product still to import. */
  row?: NewCatalogProduct
}

export type ImportPlan = {
  lines: ImportLine[]
  /** The collections to add, in Shopify's order. */
  collections: ShopifyCollection[]
  /** What stops the run before anything is fetched: a handle already taken here. */
  problems: string[]
  notes: string[]
  totals: string[]
}

/** A photo once its file is in the store: its address and pathname there, and the type and size it was put with. */
export type StoredPhoto = { url: string; pathname: string; contentType: string; bytes: number }

/** What the write takes: the collections to add, and each product with its photos copied (any already here left out). */
export type ImportBatch = {
  collections: ShopifyCollection[]
  products: (Omit<NewCatalogProduct, 'photos'> & { photos: (NewImportPhoto & { stored: StoredPhoto })[] })[]
}

export type AddedCounts = { collections: number; products: number; variants: number; photos: number }

export type ImportDeps = {
  /** The first label of the database's host. */
  hostLabel: string
  source: ConnectionSource
  /** Whether the photo store's read-write token is set. */
  storeConnected: boolean
  readShopify: () => Promise<StorefrontCatalog>
  readExisting: () => Promise<Existing>
  /** The type and size the CDN answers a HEAD with, for the photo's own format. */
  headPhoto: (photo: NewImportPhoto) => Promise<{ contentType: string; bytes: number }>
  /** The photo's bytes and the type they came back as. */
  fetchPhoto: (photo: NewImportPhoto) => Promise<{ contentType: string; body: Uint8Array }>
  /** Puts the bytes at the fixed pathname, overwriting what is there. */
  upload: (pathname: string, body: Uint8Array, contentType: string) => Promise<{ url: string; pathname: string }>
  /** Every row in one transaction, each `on conflict do nothing`: all land, or none. Answers what was added. */
  insertAll: (batch: ImportBatch) => Promise<AddedCounts>
  log: (line: string) => void
}

export const some = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
export const number = (n: number) => n.toLocaleString('en-US')
export const megabytes = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`

/** A product's line: option names, variants, photos, photos tied to a variant, the dimensions drawing. */
function detailOf(row: NewCatalogProduct): string {
  const drawing = row.photos.find((p) => p.isDimensions)
  return [
    row.product.optionNames.join(', ') || 'no options',
    some(row.variants.length, 'variant'),
    some(row.photos.length, 'photo'),
    `${row.photos.filter((p) => p.variantShopifyId !== null).length} tied`,
    drawing ? `dimensions: ${drawing.fileName}` : 'no dimensions drawing',
  ].join('  ')
}

/**
 * Every product's line, in the order they will be placed: each collection's products in Shopify's order, the
 * collections in theirs, then any product in none. A product whose Shopify id is already here is left whole
 * (the owner may have changed it since). A handle taken by another product here is a problem, which stops the
 * run before anything is fetched. Every photo must be https on Shopify's CDN host (SHOPIFY_PHOTO_HOST).
 * Throws a RunnerError for anything in Shopify's answer the catalog cannot take (a collection's or a
 * product's), a photo elsewhere included (named by its file, never its address). A real run (not `link`) that
 * finds products imported as links has a problem too: the preview must be undone before the real import.
 */
export function planImport(answer: StorefrontCatalog, existing: Existing, { link = false }: { link?: boolean } = {}): ImportPlan {
  const notes: string[] = []
  // The collections as the catalog will hold them (NFC, the Collections dialog's rules), before any product
  let shopify: StorefrontCatalog
  try {
    shopify = { ...answer, collections: answer.collections.map((c) => ({ ...c, ...mapShopifyCollection(c) })) }
  } catch (error) {
    if (error instanceof ImportProblem) throw new RunnerError(`${error.message}. Nothing was written.`)
    throw error
  }
  const byId = new Map(shopify.products.map((p) => [p.id, p]))
  const homes = new Map<string, ShopifyCollection[]>()
  for (const collection of shopify.collections) {
    for (const id of collection.productIds) {
      if (!byId.has(id)) continue
      homes.set(id, [...(homes.get(id) ?? []), { handle: collection.handle, title: collection.title }])
    }
  }
  const ordered = [
    ...new Set([...shopify.collections.flatMap((c) => c.productIds.filter((id) => byId.has(id))), ...shopify.products.map((p) => p.id)]),
  ].map((id) => byId.get(id)!)

  const imported = new Set(existing.products.flatMap((p) => (p.shopifyId ? [p.shopifyId] : [])))
  const handles = new Map(existing.products.map((p) => [p.handle, p.shopifyId]))
  const problems: string[] = []
  if (!link && existing.linkedProducts > 0) {
    problems.push(`${some(existing.linkedProducts, 'product was', 'products were')} imported as links. Remove them first: see the undo in the products skill.`)
  }
  const mapped: NewCatalogProduct[] = []
  const lines = ordered.map((product): ImportLine => {
    const places = homes.get(product.id) ?? []
    if (places.length === 0) notes.push(`${product.handle} is in no collection: imported with none.`)
    if (places.length > 1) notes.push(`${product.handle} is in two or more collections: ${places.map((c) => c.title).join(', ')}. Imported into ${places[0].title}.`)
    let row: NewCatalogProduct
    try {
      row = mapShopifyProduct(product, places[0] ?? null, SHOPIFY_PHOTO_HOST)
    } catch (error) {
      if (error instanceof ImportProblem) throw new RunnerError(`${error.message}. Nothing was written.`)
      throw error
    }
    mapped.push(row)
    notes.push(...row.notes.map((note) => `${product.handle}: ${note}.`))
    if (imported.has(product.id)) return { handle: product.handle, outcome: 'already imported', detail: detailOf(row) }
    if (handles.has(product.handle)) {
      problems.push(`${product.handle}: that handle is taken by a product that did not come from Shopify. Change one of the two handles first.`)
    }
    return { handle: product.handle, outcome: 'import', detail: detailOf(row), row }
  })

  const collections = shopify.collections.filter((c) => !existing.collectionHandles.has(c.handle)).map(({ handle, title }) => ({ handle, title }))
  const toAdd = lines.filter((l) => l.row).length
  const sizes = shopify.collections.map((c) => `${c.title} ${c.productIds.filter((id) => byId.has(id)).length}`).join(', ')
  const drawings = mapped.reduce((n, row) => n + row.photos.filter((p) => p.isDimensions).length, 0)
  const totals = [
    `${some(shopify.collections.length, 'collection')}: ${sizes}. ${some(mapped.length, 'product')}, ${some(mapped.reduce((n, r) => n + r.variants.length, 0), 'variant')}, ${some(mapped.reduce((n, r) => n + r.photos.length, 0), 'photo')}, ${some(drawings, 'dimensions drawing')}.`,
    `To add: ${some(toAdd, 'product')}, ${some(collections.length, 'collection')}. Already imported: ${some(lines.length - toAdd, 'product')}.`,
  ]
  return { lines, collections, problems, notes, totals }
}

/** The photos of the products still to import whose rows are not here yet: the ones to copy, in order. */
function photosToCopy(rows: readonly NewCatalogProduct[], existing: Existing) {
  return rows.flatMap((row) => row.photos.filter((photo) => !existing.photoIds.has(photo.shopifyId)).map((photo) => ({ row, photo })))
}

/**
 * The run. With `--link` it is a preview for the copy: the same plan, rules and one transaction, but no photo is
 * fetched or put and no store is needed; each photo's row points at its light address on Shopify's CDN
 * (`linkAddress`), its type and size from a HEAD of that address.
 */
export async function runImport(args: readonly string[], deps: ImportDeps): Promise<number> {
  const apply = args.includes('--apply')
  const production = args.includes('--production')
  const link = args.includes('--link')
  const from = deps.source === 'environment' ? "this command's environment" : '.env.local (the copy)'
  deps.log(`Database: ${deps.hostLabel}, from ${from}. ${apply ? 'APPLY: this run writes to it.' : 'Dry run, nothing will be written.'}`)
  if (link) deps.log('Photos are linked to Shopify, not copied. This is a preview.')
  const unknown = args.filter((a, i) => !['--apply', '--production', '--host', '--link'].includes(a) && args[i - 1] !== '--host')
  if (unknown.length > 0) throw new RunnerError('Usage: npx tsx scripts/import-shopify.ts [--production] [--link] [--apply --host <label>]')
  // Only the copy, which is what .env.local names: a connection given in the command could be production's
  if (link && (production || deps.source === 'environment')) throw new RunnerError('Linked photos are for the copy only. Production holds its own files.')
  if (production && deps.source === '.env.local') {
    throw new RunnerError("--production, but DATABASE_URL came from .env.local, which is the copy. Nothing read. Give production's DATABASE_URL in this command's environment.")
  }
  if (!production && deps.source === 'environment') deps.log('Caution: this run is not reading .env.local. If this database is production, add --production.')
  requireHostForApply(args, deps.hostLabel)
  // Before anything is read: an apply has to be able to put the photos somewhere
  if (apply && !link && !deps.storeConnected) {
    deps.log('The photo store is not connected. Nothing was written.')
    return 1
  }

  const [shopify, existing] = await Promise.all([deps.readShopify(), deps.readExisting()])
  const plan = planImport(shopify, existing, { link })
  const width = Math.max(0, ...plan.lines.map((l) => l.handle.length))
  for (const line of plan.lines) deps.log(`${line.handle.padEnd(width)}  ${line.outcome.padEnd(16)}  ${line.detail}`)
  deps.log('')
  for (const note of plan.notes) deps.log(note)
  if (plan.problems.length > 0) {
    for (const problem of plan.problems) deps.log(problem)
    deps.log('Nothing was written.')
    return 1
  }
  for (const line of plan.totals) deps.log(line)

  const rows = plan.lines.flatMap((l) => (l.row ? [l.row] : []))
  const copies = photosToCopy(rows, existing)
  if (!apply) return link ? dryRunLinks(deps, rows, copies) : dryRun(deps, rows, copies)
  if (rows.length === 0) {
    deps.log('Nothing to add: every product is already imported. Nothing was added.')
    return 0
  }
  const stored = link ? await linkPhotos(deps, rows, copies) : await copyPhotos(deps, rows, copies)
  if (stored === null) return 1

  const batch: ImportBatch = {
    collections: plan.collections,
    products: rows.map((row) => ({
      ...row,
      photos: row.photos.flatMap((photo) => {
        const file = stored.get(photo.shopifyId)
        return file ? [{ ...photo, stored: file }] : []
      }),
    })),
  }
  let added: AddedCounts
  try {
    added = await deps.insertAll(batch)
  } catch (error) {
    deps.log(safeErrorLine(error, 'The batch failed'))
    deps.log('The batch is one transaction, so most likely nothing was added. But if the database committed and its answer was lost, all of it was.')
    deps.log('Next: run the same command without --apply. "already imported" shows what landed. Then --apply again adds only what is missing.')
    return 1
  }
  const raced = rows.length - added.products
  deps.log(
    `Added ${some(added.collections, 'collection')}, ${some(added.products, 'product')}, ${some(added.variants, 'variant')}, ${some(added.photos, 'photo')}.` +
      (raced > 0 ? ` ${some(raced, 'product was', 'products were')} imported meanwhile and left as they are.` : ''),
  )
  return 0
}

type Copies = { row: NewCatalogProduct; photo: NewImportPhoto }[]

/**
 * Every file first, one at a time: fetched in its named type and put at its fixed pathname. A photo that cannot
 * be copied stops the run before any row is written (null).
 */
async function copyPhotos(deps: ImportDeps, rows: NewCatalogProduct[], copies: Copies): Promise<Map<string, StoredPhoto> | null> {
  const stored = new Map<string, StoredPhoto>()
  for (const row of rows) {
    let bytes = 0
    const mine = copies.filter((copy) => copy.row === row)
    for (const { photo } of mine) {
      try {
        const fetched = await deps.fetchPhoto(photo)
        const wanted = CONTENT_TYPE[photo.format]
        if (fetched.contentType !== wanted) throw new RunnerError(`the CDN answered ${fetched.contentType}, not ${wanted}`)
        const put = await deps.upload(photo.pathname, fetched.body, fetched.contentType)
        stored.set(photo.shopifyId, { url: put.url, pathname: put.pathname, contentType: fetched.contentType, bytes: fetched.body.byteLength })
        bytes += fetched.body.byteLength
      } catch (error) {
        deps.log(`${photo.fileName} of ${row.product.handle} could not be copied: ${safeErrorLine(error, 'the fetch or the store failed')}.`)
        deps.log('Nothing was written. The files copied so far stay in the store, where the next run puts the same ones.')
        return null
      }
    }
    if (mine.length > 0) deps.log(`Copied ${row.product.handle}: ${some(mine.length, 'photo')}, ${number(bytes)} bytes.`)
  }

  return stored
}

/** The light CDN address a preview's row points at, asked with the same guarded HEAD as a dry run. */
const linked = (photo: NewImportPhoto): NewImportPhoto => ({ ...photo, source: photo.link })

/** A type the photo store takes, as a linked photo must be. */
const isPhotoType = (type: string) => (PHOTO_TYPES as readonly string[]).includes(type)

/**
 * A preview's photos: one HEAD of each light CDN address, one at a time, its type and size kept; nothing fetched
 * or put. A photo the CDN does not answer with one stops the run before any row is written (null).
 */
async function linkPhotos(deps: ImportDeps, rows: NewCatalogProduct[], copies: Copies): Promise<Map<string, StoredPhoto> | null> {
  const stored = new Map<string, StoredPhoto>()
  for (const row of rows) {
    const mine = copies.filter((copy) => copy.row === row)
    for (const { photo } of mine) {
      try {
        const head = await deps.headPhoto(linked(photo))
        if (!isPhotoType(head.contentType)) throw new RunnerError(`the CDN answered ${head.contentType}, not a photo`)
        stored.set(photo.shopifyId, { url: photo.link, pathname: photo.pathname, contentType: head.contentType, bytes: head.bytes })
      } catch (error) {
        deps.log(`${photo.fileName} of ${row.product.handle} could not be linked: ${safeErrorLine(error, 'the CDN did not answer')}.`)
        deps.log('Nothing was written.')
        return null
      }
    }
    if (mine.length > 0) deps.log(`Linked ${row.product.handle}: ${some(mine.length, 'photo')}.`)
  }
  return stored
}

/** A preview's dry run: one HEAD a light address, the bytes in all, and any that is not a photo. */
async function dryRunLinks(deps: ImportDeps, rows: NewCatalogProduct[], copies: Copies): Promise<number> {
  let bytes = 0
  let unreadable = 0
  const types = new Map<string, number>()
  for (const { row, photo } of copies) {
    try {
      const head = await deps.headPhoto(linked(photo))
      bytes += head.bytes
      types.set(head.contentType, (types.get(head.contentType) ?? 0) + 1)
      if (!isPhotoType(head.contentType)) {
        unreadable++
        deps.log(`${photo.fileName} of ${row.product.handle}: the CDN answers ${head.contentType}, not a photo.`)
      }
    } catch (error) {
      unreadable++
      deps.log(`${photo.fileName} of ${row.product.handle}: ${safeErrorLine(error, 'the CDN did not answer')}.`)
    }
  }
  if (copies.length > 0) {
    const split = [...types].map(([type, n]) => `${n} ${type}`).join(', ')
    deps.log(`Photos to link: ${copies.length}, ${number(bytes)} bytes (${megabytes(bytes)})${split ? `: ${split}` : ''}.`)
  }
  if (unreadable > 0) {
    deps.log(`Dry run: ${some(unreadable, 'photo')} could not be linked. An apply would stop.`)
    return 1
  }
  deps.log(rows.length > 0 ? `Dry run: would add ${some(rows.length, 'product')}. Add --apply --host ${deps.hostLabel} to write, and keep --link.` : 'Dry run: nothing left to add.')
  return 0
}

/** One HEAD a photo still to copy: the bytes in all, and any photo the CDN would not hand over in its name's format. */
async function dryRun(deps: ImportDeps, rows: NewCatalogProduct[], copies: Copies): Promise<number> {
  let bytes = 0
  let unreadable = 0
  const types = new Map<string, number>()
  for (const { row, photo } of copies) {
    const wanted = CONTENT_TYPE[photo.format]
    try {
      const head = await deps.headPhoto(photo)
      bytes += head.bytes
      types.set(head.contentType, (types.get(head.contentType) ?? 0) + 1)
      if (head.contentType !== wanted) {
        unreadable++
        deps.log(`${photo.fileName} of ${row.product.handle}: the CDN answers ${head.contentType}, not ${wanted}.`)
      }
    } catch (error) {
      unreadable++
      deps.log(`${photo.fileName} of ${row.product.handle}: ${safeErrorLine(error, 'the CDN did not answer')}.`)
    }
  }
  if (copies.length > 0) {
    const split = [...types].map(([type, n]) => `${n} ${type}`).join(', ')
    deps.log(`Photos to copy: ${copies.length}, ${number(bytes)} bytes (${megabytes(bytes)})${split ? `: ${split}` : ''}.`)
  }
  if (unreadable > 0) {
    deps.log(`Dry run: ${some(unreadable, 'photo')} could not be read as their names say. An apply would stop.`)
    return 1
  }
  deps.log(rows.length > 0 ? `Dry run: would add ${some(rows.length, 'product')}. Add --apply --host ${deps.hostLabel} to write.` : 'Dry run: nothing left to add.')
  return 0
}

// The Storefront read. One query: every product with what the import keeps, and every collection with its
// products' ids in order; paged by cursor, 250 a page. A product's variants and photos are read one page each.
const PRODUCT_FIELDS = `
  id handle title description productType tags
  options { name values }
  size: metafield(namespace: "custom", key: "size") { value }
  multisize: metafield(namespace: "custom", key: "multisize") { value }
  variants(first: 250) { pageInfo { hasNextPage } nodes { id selectedOptions { name value } price { amount } availableForSale weight weightUnit image { id } } }
  images(first: 250) {
    pageInfo { hasNextPage }
    nodes {
      id url altText width height
      pngUrl: url(transform: { preferredContentType: PNG })
      jpgUrl: url(transform: { preferredContentType: JPG })
    }
  }`

export const CATALOG_QUERY = `query Catalog($products: String, $collections: String, $withProducts: Boolean!, $withCollections: Boolean!) {
  products(first: 250, after: $products) @include(if: $withProducts) { pageInfo { hasNextPage endCursor } nodes { ${PRODUCT_FIELDS} } }
  collections(first: 250, after: $collections) @include(if: $withCollections) {
    pageInfo { hasNextPage endCursor }
    nodes { handle title products(first: 250) { pageInfo { hasNextPage } nodes { id } } }
  }
}`

type Page<T> = { pageInfo: { hasNextPage: boolean; endCursor?: string | null }; nodes: T[] }
type ProductNode = Omit<ShopifyProduct, 'size' | 'multisize' | 'variants' | 'images'> & {
  size: { value: string } | null
  multisize: { value: string } | null
  variants: Page<ShopifyVariant>
  images: Page<ShopifyImage>
}
type CollectionNode = { handle: string; title: string; products: Page<{ id: string }> }
type CatalogAnswer = { data?: { products?: Page<ProductNode>; collections?: Page<CollectionNode> }; errors?: { message: string }[] }

/**
 * Reads the catalog through the Storefront API, read only, with the website's store and token. Never puts
 * either in what it throws: Shopify's own words have the store's address taken out.
 */
export async function readStorefront(domain: string | undefined, token: string | undefined, fetcher: typeof fetch = fetch): Promise<StorefrontCatalog> {
  const store = domain?.trim()
  const key = token?.trim()
  if (!store || !key || /[/\s]/.test(store)) {
    throw new RunnerError(
      "NEXT_PUBLIC_SHOPIFY_DOMAIN and NEXT_PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN must be given in this command's environment, from the website's .env.local. The products skill has the command.",
    )
  }
  const scrub = (text: string) => text.split(store).join('<store>').split(key).join('<token>')
  const products: ShopifyProduct[] = []
  const collections: StorefrontCatalog['collections'] = []
  let cursors = { products: null as string | null, collections: null as string | null }
  let want = { products: true, collections: true }
  while (want.products || want.collections) {
    let answer: CatalogAnswer
    try {
      const response = await fetcher(`https://${store}/api/${SHOPIFY_API_VERSION}/graphql.json`, {
        method: 'POST',
        signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
        headers: { 'content-type': 'application/json', 'X-Shopify-Storefront-Access-Token': key },
        body: JSON.stringify({ query: CATALOG_QUERY, variables: { ...cursors, withProducts: want.products, withCollections: want.collections } }),
      })
      if (!response.ok) throw new RunnerError(`Shopify answered ${response.status}. Nothing was written.`)
      answer = (await response.json()) as CatalogAnswer
    } catch (error) {
      throw new RunnerError(`${safeErrorLine(error, 'Shopify could not be read')}`)
    }
    if (answer.errors?.length) throw new RunnerError(`Shopify refused the query: ${scrub(answer.errors.map((e) => e.message).join('; '))}`)
    const page = answer.data ?? {}
    if (want.products) {
      if (!page.products) throw new RunnerError('Shopify answered without the products.')
      for (const node of page.products.nodes) {
        if (node.variants.pageInfo.hasNextPage || node.images.pageInfo.hasNextPage) {
          throw new RunnerError(`${node.handle}: more than 250 variants or photos. The import reads one page of each.`)
        }
        products.push({ ...node, size: node.size?.value ?? null, multisize: node.multisize?.value ?? null, variants: node.variants.nodes, images: node.images.nodes })
      }
      want = { ...want, products: page.products.pageInfo.hasNextPage }
      cursors = { ...cursors, products: page.products.pageInfo.endCursor ?? null }
    }
    if (want.collections) {
      if (!page.collections) throw new RunnerError('Shopify answered without the collections.')
      for (const node of page.collections.nodes) {
        if (node.products.pageInfo.hasNextPage) throw new RunnerError(`The collection ${node.handle} has more than 250 products. The import reads one page.`)
        collections.push({ handle: node.handle, title: node.title, productIds: node.products.nodes.map((p) => p.id) })
      }
      want = { ...want, collections: page.collections.pageInfo.hasNextPage }
      cursors = { ...cursors, collections: page.collections.pageInfo.endCursor ?? null }
    }
  }
  return { collections, products }
}

/** The content type an answer names, without its parameters. */
function typeOf(response: Response): string {
  return (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
}

/** How long one request to Shopify or its CDN may take. */
const REQUEST_LIMIT_MS = 30_000

const TOO_LARGE = `the CDN answered more than ${MAX_PHOTO_BYTES / 1024 / 1024} MB`

/**
 * A photo request: the format its name says, no redirect followed (the address is the CDN's own, checked by
 * the plan), 30 seconds at most. A size said over the store's limit is refused before any byte is read.
 */
async function askForPhoto(photo: NewImportPhoto, method: 'GET' | 'HEAD', fetcher: typeof fetch): Promise<Response> {
  const response = await fetcher(photo.source, {
    method,
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_LIMIT_MS),
    headers: { accept: CONTENT_TYPE[photo.format] },
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new RunnerError(`the CDN answered ${response.status}`)
  }
  if (Number(response.headers.get('content-length')) > MAX_PHOTO_BYTES) {
    await response.body?.cancel()
    throw new RunnerError(TOO_LARGE)
  }
  return response
}

/** A photo's type and size, from a HEAD that asks for the format its name says. */
export async function headPhoto(photo: NewImportPhoto, fetcher: typeof fetch = fetch): Promise<{ contentType: string; bytes: number }> {
  const response = await askForPhoto(photo, 'HEAD', fetcher)
  const length = Number(response.headers.get('content-length'))
  if (!Number.isInteger(length) || length <= 0) throw new RunnerError('the CDN gave no size')
  return { contentType: typeOf(response), bytes: length }
}

/**
 * A photo's bytes, asked for in the format its name says, and the type they came back as. Read as a stream and
 * given up at the store's limit, whatever size the answer said or did not say.
 */
export async function fetchPhoto(photo: NewImportPhoto, fetcher: typeof fetch = fetch): Promise<{ contentType: string; body: Uint8Array }> {
  const response = await askForPhoto(photo, 'GET', fetcher)
  if (!response.body) throw new RunnerError('the CDN answered with no bytes')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_PHOTO_BYTES) {
      await reader.cancel()
      throw new RunnerError(TOO_LARGE)
    }
    chunks.push(value)
  }
  if (size === 0) throw new RunnerError('the CDN answered with no bytes')
  const body = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    body.set(chunk, at)
    at += chunk.byteLength
  }
  return { contentType: typeOf(response), body }
}
