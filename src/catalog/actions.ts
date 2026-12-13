'use server'

import { asc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { catalogCollections, catalogProducts, catalogVariants } from '@/db/schema'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { tagsOf } from './catalog'
import { HANDLE_MAX, firstFreeHandle, handleProblem, slugOf } from './rules'

// The catalog's writes: products and collections. Admins only (section products). A handle that is taken and a
// collection that is not there (or still has products) are told by the database's own refusal, never by a read
// first: the read could be stale by the time the write lands.

const id = z.string().min(1).max(255)
const title = (max: number) => z.string().trim().min(1, 'Give it a name.').max(max, `Keep the name under ${max} characters.`)
/** A handle a person typed: trimmed, then `handleProblem`'s rule, within the column's length. */
const handle = (max: number) =>
  z
    .string()
    .trim()
    .superRefine((text, ctx) => {
      const problem = text.length > max ? `Keep the address under ${max} characters.` : handleProblem(text)
      if (problem) ctx.addIssue({ code: 'custom', message: problem })
    })

const createSchema = z.object({ title: title(200), collectionId: id.nullable() })
const detailsSchema = z.object({
  id,
  title: title(200),
  handle: handle(HANDLE_MAX),
  collectionId: id.nullable(),
  description: z.string().max(20_000, 'Keep the description under 20,000 characters.'),
  sizeText: z.string().trim().max(2_000, 'Keep the size under 2,000 characters.'),
  productType: z.string().trim().max(100, 'Keep the type under 100 characters.'),
  // One comma-separated line, as typed in the dialog
  tags: z
    .string()
    .max(5_000, 'Keep the tags shorter.')
    .transform(tagsOf)
    .refine((tags) => tags.length <= 50, 'Keep it to 50 tags.')
    .refine((tags) => tags.every((tag) => tag.length <= 100), 'Keep each tag under 100 characters.'),
})
const onWebsiteSchema = z.object({ id, onWebsite: z.boolean() })
const collectionSchema = z.object({ id: id.optional(), title: title(100), handle: handle(100) })
const moveSchema = z.object({ id, direction: z.enum(['up', 'down']) })
const byId = z.object({ id })

const CHECK = 'Check the marked fields.'
const GONE = 'That product is gone.'
const COLLECTION_GONE = 'That collection is gone.'
const TAKEN = 'That address is taken.'
const IN_USE = 'Move its products first.'

const PRODUCT_HANDLE = 'catalog_products_handle_unique'
const COLLECTION_HANDLE = 'catalog_collections_handle_unique'
// A product's collection: refused on a write naming one that is not there, and on deleting one still in use
const PRODUCT_COLLECTION = 'catalog_products_collection_id_catalog_collections_id_fk'

/** How many times a new product reads the taken handles again after the unique index refused its pick. */
const HANDLE_TRIES = 5

function database() {
  if (!db) throw new Error('No database: the catalog cannot be saved.')
  return db
}

/**
 * Whether the database refused the write with this Postgres code on this constraint, on the error or on what
 * it wraps (drizzle wraps the driver's error as its cause).
 */
function refusedBy(error: unknown, code: '23505' | '23503', constraint: string): boolean {
  for (let at: unknown = error, depth = 0; at && typeof at === 'object' && depth < 4; at = (at as { cause?: unknown }).cause, depth++) {
    const found = at as { code?: unknown; constraint?: unknown }
    if (typeof found.code === 'string' && /^[0-9A-Z]{5}$/.test(found.code)) return found.code === code && found.constraint === constraint
  }
  return false
}

/**
 * A new product: its title, its collection or none, switched off the website, and its one variant at $0, in one
 * transaction. The handle is made from the title (`product` for a title of only symbols), with the first free
 * number appended while it is taken. Two people adding the same name at once both read it free; the unique index
 * refuses the second, which reads again and takes the next number. Answers the new product's id.
 */
export async function createProduct(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('products')
    const data = createSchema.parse(input)
    const store = database()
    const base = slugOf(data.title) || 'product'
    // Every handle a number could make from this base starts with its first 190 characters
    const prefix = base.slice(0, HANDLE_MAX - 10)
    for (let attempt = 1; ; attempt++) {
      const rows = await store
        .select({ handle: catalogProducts.handle })
        .from(catalogProducts)
        .where(sql`left(${catalogProducts.handle}, ${prefix.length}) = ${prefix}`)
      const productId = crypto.randomUUID()
      try {
        await store.batch([
          store.insert(catalogProducts).values({
            id: productId,
            handle: firstFreeHandle(base, new Set(rows.map((row) => row.handle))),
            title: data.title,
            collectionId: data.collectionId,
            position: sql`(select coalesce(max(position), -1) + 1 from catalog_products)`,
          }),
          store.insert(catalogVariants).values({ id: crypto.randomUUID(), productId, position: 0, priceCents: 0 }),
        ])
      } catch (error) {
        if (refusedBy(error, '23505', PRODUCT_HANDLE) && attempt < HANDLE_TRIES) continue
        if (refusedBy(error, '23503', PRODUCT_COLLECTION)) return fail(CHECK, { collectionId: COLLECTION_GONE })
        throw error
      }
      revalidateOffice()
      return ok({ id: productId })
    }
  } catch (error) {
    return failureOf(error)
  }
}

/** The Details card: title, handle, collection, description, size, type and tags. */
export async function saveProductDetails(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = detailsSchema.parse(input)
    let saved: { id: string }[]
    try {
      saved = await database()
        .update(catalogProducts)
        .set({
          title: data.title,
          handle: data.handle,
          collectionId: data.collectionId,
          description: data.description,
          sizeText: data.sizeText,
          productType: data.productType,
          tags: data.tags,
          updatedAt: sql`now()`,
        })
        .where(eq(catalogProducts.id, data.id))
        .returning({ id: catalogProducts.id })
    } catch (error) {
      if (refusedBy(error, '23505', PRODUCT_HANDLE)) return fail(CHECK, { handle: TAKEN })
      if (refusedBy(error, '23503', PRODUCT_COLLECTION)) return fail(CHECK, { collectionId: COLLECTION_GONE })
      throw error
    }
    if (saved.length === 0) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** On the website, or off it. Nothing reads the switch yet but this page. */
export async function setOnWebsite(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = onWebsiteSchema.parse(input)
    const [saved] = await database()
      .update(catalogProducts)
      .set({ onWebsite: data.onWebsite, updatedAt: sql`now()` })
      .where(eq(catalogProducts.id, data.id))
      .returning({ id: catalogProducts.id })
    if (!saved) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Deletes a product in one statement. The foreign keys do the rest: its variants and photo rows go with it, and
 * an order's line that pointed at it keeps its own title and price, with no pointer. No file leaves the photo store.
 */
export async function deleteProduct(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = byId.parse(input)
    const [deleted] = await database().delete(catalogProducts).where(eq(catalogProducts.id, data.id)).returning({ id: catalogProducts.id })
    if (!deleted) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** A collection's title and handle: a new one goes last; with an id, that one is renamed. */
export async function saveCollection(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = collectionSchema.parse(input)
    const store = database()
    try {
      if (data.id === undefined) {
        await store.insert(catalogCollections).values({
          id: crypto.randomUUID(),
          title: data.title,
          handle: data.handle,
          position: sql`(select coalesce(max(position), -1) + 1 from catalog_collections)`,
        })
      } else {
        const [saved] = await store
          .update(catalogCollections)
          .set({ title: data.title, handle: data.handle, updatedAt: sql`now()` })
          .where(eq(catalogCollections.id, data.id))
          .returning({ id: catalogCollections.id })
        if (!saved) return fail(COLLECTION_GONE)
      }
    } catch (error) {
      if (refusedBy(error, '23505', COLLECTION_HANDLE)) return fail(CHECK, { handle: TAKEN })
      throw error
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * One place earlier or later, as a quick link moves: the collection trades places with its neighbour, in one
 * statement that writes only the rows whose number changes. At either end it does nothing.
 */
export async function moveCollection(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = moveSchema.parse(input)
    const store = database()
    const order = await store
      .select({ id: catalogCollections.id, position: catalogCollections.position })
      .from(catalogCollections)
      .orderBy(asc(catalogCollections.position), asc(catalogCollections.createdAt), asc(catalogCollections.id))
    const at = order.findIndex((collection) => collection.id === data.id)
    if (at === -1) return fail(COLLECTION_GONE)
    const to = data.direction === 'up' ? at - 1 : at + 1
    if (to < 0 || to >= order.length) return ok()

    const moved = [...order]
    ;[moved[at], moved[to]] = [moved[to], moved[at]]
    const changes = moved.map((collection, position) => ({ id: collection.id, position })).filter(({ id: key, position }) => order.find((c) => c.id === key)!.position !== position)
    if (changes.length > 0) {
      const values = sql.join(
        changes.map(({ id: key, position }) => sql`(${key}, ${position}::int)`),
        sql`, `,
      )
      await store.execute(sql`
        update catalog_collections c set position = v.position,
          updated_at = case when c.id = ${data.id} then now() else c.updated_at end
        from (values ${values}) as v(id, position)
        where c.id = v.id
      `)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Deletes a collection no product is in. One still in use is refused by its foreign key: Move its products first. */
export async function deleteCollection(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = byId.parse(input)
    let deleted: { id: string }[]
    try {
      deleted = await database().delete(catalogCollections).where(eq(catalogCollections.id, data.id)).returning({ id: catalogCollections.id })
    } catch (error) {
      if (refusedBy(error, '23503', PRODUCT_COLLECTION)) return fail(IN_USE)
      throw error
    }
    if (deleted.length === 0) return fail(COLLECTION_GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
