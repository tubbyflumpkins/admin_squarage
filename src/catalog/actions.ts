'use server'

import { and, asc, eq, ne, sql, type SQL } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { catalogCollections, catalogPhotos, catalogProducts, catalogVariants } from '@/db/schema'
import { failureOf, refusedBy } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { photoStoreConfigured, storedPhoto } from './blob'
import { photoBackupOn, UPLOADS_PAUSED } from './photoDisplay'
import { tagsOf } from './catalog'
import { getDesign } from './queries'
import { COLLECTION_TEXT_MAX, HANDLE_MAX, OPTION_TEXT_MAX, PHOTO_SIDE_MAX, TAGS_MAX, TAG_MAX, TITLE_MAX, containedValuesProblem, firstFreeHandle, handleProblemWithin, optionChange, optionNamesProblem, sameValues, slugOf, valuesProblem } from './rules'
import {
  deletePhoto, deleteVariant, insertPhoto, insertVariant, lockProduct, lockProductOfPhoto, lockProductOfVariant, moveVariantRow, placePhotoRow, restorePhotoRows, setVariantPhotoRow,
  syncPhotoValues, updatePhoto, updatePrices, updateVariant, writeOptionNames,
} from './statements'

// The catalog's writes: products, their options and variants, and collections. Admins only (section products).
// A handle that is taken and a collection that is not there (or still has products) are told by the database's
// own refusal, never by a read first: the read could be stale by the time the write lands.

const id = z.string().min(1).max(255)
const title = (max: number) => z.string().trim().min(1, 'Give it a name.').max(max, `Keep the name under ${max} characters.`)
/** A handle a person typed: trimmed, then `handleProblem`'s rule, within the column's length. */
const handle = (max: number) =>
  z
    .string()
    .trim()
    .superRefine((text, ctx) => {
      const problem = handleProblemWithin(text, max)
      if (problem) ctx.addIssue({ code: 'custom', message: problem })
    })

const createSchema = z.object({ title: title(TITLE_MAX), collectionId: id.nullable(), designId: id.nullable().optional() })
const designSchema = z.object({ id, designId: id.nullable() })
const detailsSchema = z.object({
  id,
  title: title(TITLE_MAX),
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
    .refine((tags) => tags.length <= TAGS_MAX, `Keep it to ${TAGS_MAX} tags.`)
    .refine((tags) => tags.every((tag) => tag.length <= TAG_MAX), `Keep each tag under ${TAG_MAX} characters.`),
})
const onWebsiteSchema = z.object({ id, onWebsite: z.boolean() })
const collectionSchema = z.object({ id: id.optional(), title: title(COLLECTION_TEXT_MAX), handle: handle(COLLECTION_TEXT_MAX) })
const moveSchema = z.object({ id, direction: z.enum(['up', 'down']) })
const byId = z.object({ id })

const optionText = z.string().trim().max(OPTION_TEXT_MAX, `Keep it under ${OPTION_TEXT_MAX} characters.`)
const namesSchema = z.object({
  id,
  names: z
    .array(z.string().trim())
    .max(10)
    .superRefine((names, ctx) => {
      const problem = optionNamesProblem(names)
      if (problem) ctx.addIssue({ code: 'custom', message: problem })
    }),
  // What every variant there is gets for a name being added; blank is none
  fill: optionText.optional(),
})
const priceCents = z.number().int().min(0, 'A price cannot be below zero.').max(999_999_999, 'That is more than a price can be.')
const variantFields = {
  values: z.array(optionText.min(1, 'Give each option a value.')).max(10),
  priceCents,
  weightLb: z.number().int().min(0, 'A weight cannot be below zero.').max(100_000, 'Keep the weight under 100,000 lb.').nullable(),
  forSale: z.boolean(),
}
// A price or a weight that is not sent: a new variant takes the last one's (in the insert itself); one that is there keeps
// its own. The product page sends no weight, and a price only for a new variant on a product whose prices differ
const variantInput = { values: variantFields.values, forSale: variantFields.forSale, priceCents: variantFields.priceCents.optional(), weightLb: variantFields.weightLb.optional() }
const addVariantSchema = z.object({ productId: id, ...variantInput })
const saveVariantSchema = z.object({ id, ...variantInput })
// One price, and which of the product's variants it is set on (pricing.ts): all, an option's value, or one variant
const pricesSchema = z.object({
  productId: id,
  scope: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('all') }),
    z.object({ kind: z.literal('option'), at: z.number().int().min(0).max(9), value: z.string().min(1).max(OPTION_TEXT_MAX) }),
    z.object({ kind: z.literal('variant'), variantId: id }),
  ]),
  priceCents,
})

const photoSide = z
  .number()
  .int('A photo is a whole number of pixels on a side.')
  .min(1, 'A photo is at least 1 pixel on a side.')
  .max(PHOTO_SIDE_MAX, 'A photo is at most 20,000 pixels on a side.')
const addPhotoSchema = z.object({ productId: id, url: z.string().min(1).max(2_000), width: photoSide, height: photoSide })
const savePhotoSchema = z.object({
  id,
  alt: z.string().trim().max(500, 'Keep the alt text under 500 characters.'),
  // Sent only when what the photo belongs to is being changed: left out, its tie and what it shows are kept
  variantId: id.nullable().optional(),
  isDimensions: z.boolean(),
})

// Where a photo is put (PhotoPlace, photoOrder.ts): with no box before another photo or last; with `box` in that box,
// keeping its place unless `before` gives it one among that box's photos. A place or a box, or there is nothing to do
const placePhotoSchema = z
  .object({ id, before: id.nullable().optional(), box: z.object({ variantId: id.nullable() }).optional() })
  .refine((place) => place.before !== undefined || place.box !== undefined)
// A stored position: any whole number the column takes
const position = z.number().int().min(-2_147_483_648).max(2_147_483_647)
// Wide on purpose: what the move left must be said as the row has it, whatever an old row holds. The statement decides what may be written
const tieSchema = z.object({ variantId: id.nullable(), optionValues: z.array(z.string().max(500)).max(10) })
const undoPhotoSchema = z
  .object({ id, rows: z.array(z.object({ id, left: position, was: position })).min(1).max(2_000), left: tieSchema, was: tieSchema })
  .refine((undo) => undo.rows.some((row) => row.id === undo.id))
const variantPhotoSchema = z.object({ variantId: id, photoId: id.nullable() })

const CHECK = 'Check the marked fields.'
const GONE = 'That product is gone.'
const COLLECTION_GONE = 'That collection is gone.'
const TAKEN = 'That address is taken.'
const IN_USE = 'Move its products first.'
const VARIANT_GONE = 'That one is gone.'
const VALUES_TAKEN = 'Another one already has these options.'
const LAST_VARIANT = 'A product needs at least one.'
const WOULD_BE_ALIKE = 'Two of them would be the same. Remove one first.'
const OPTIONS_CHANGED = 'The options have changed. Close this and look again.'
const FILL_NEEDED = 'Say what it is for the ones you have.'
const SAVE_FAILED = 'That did not save. Try again.'
const DESIGN_GONE = 'That design is no longer in labs.'
const NO_PHOTO_STORE = 'Photo storage is not connected yet.'
const NOT_IN_STORE = 'That file is not in the photo store.'
const PHOTO_GONE = 'That photo is gone.'
const OPTION_GONE = 'That option is gone.'
const PHOTOS_CHANGED = 'The photos have changed. Look again.'
const MOVED_SINCE = 'That photo has moved since. Put it back by hand.'
const NOT_ITS_PHOTO = 'That photo cannot be used here.'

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
 * Whether labs has this design, a preset in the manifest or a saved design not deleted. Read first: it lives in
 * labs' own table (or labs' code) and no foreign key can hold it, so it may vanish later all the same, which the
 * Design card shows.
 */
async function labsHas(designId: string): Promise<boolean> {
  return (await getDesign(designId)) !== null
}

/**
 * A new product: its title, its collection or none, its labs design or none (checked first), switched off the
 * website, and its one variant at $0, in one transaction. The handle is made from the title (`product` for a
 * title of only symbols), with the first free number appended while it is taken. Two people adding the same
 * name at once both read it free; the unique index refuses the second, which reads again and takes the next
 * number. Answers the new product's id.
 */
export async function createProduct(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('products')
    const data = createSchema.parse(input)
    const designId = data.designId ?? null
    if (designId !== null && !(await labsHas(designId))) return fail(DESIGN_GONE)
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
            designId,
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

/** The labs design a product is made from, or none (null). One labs does not have is refused. */
export async function setProductDesign(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = designSchema.parse(input)
    if (data.designId !== null && !(await labsHas(data.designId))) return fail(DESIGN_GONE)
    const [saved] = await database()
      .update(catalogProducts)
      .set({ designId: data.designId, updatedAt: sql`now()` })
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

// Options and variants. Each write is one transaction (db.batch: the Neon HTTP driver's sql.transaction): the
// product's row locked first, then the write, whose own WHERE carries its check (statements.ts). So two tabs at
// once run one after another, and the second one's check sees what the first one left: a product keeps at
// least one variant, and no two of its variants have the same option values. A read after a write that took
// nothing only words the refusal, and refreshes the pages, since the one that asked is showing something stale.

type Row = Record<string, unknown>

/**
 * One transaction: the product's lock, then the write, then `after` when given (it sees what the write left: the
 * photos' shown values brought in step with their variants'). Hands back what the lock and the write answered.
 */
async function lockedWrite(lock: SQL, write: SQL, after?: SQL): Promise<{ locked: boolean; rows: Row[] }> {
  const store = database()
  const statements = [store.execute(lock), store.execute(write), ...(after ? [store.execute(after)] : [])] as [ReturnType<typeof store.execute>, ...ReturnType<typeof store.execute>[]]
  const [held, answer] = (await store.batch(statements)) as { rows: Row[] }[]
  return { locked: held.rows.length > 0, rows: answer.rows }
}

/** A refusal, with the pages refreshed: the one that asked is showing something that is no longer so. */
function refused(message: string): ActionResult<never> {
  revalidateOffice()
  return fail(message)
}

/** Why a variant's values were not written, read after the write took nothing: the count, or another one has them. */
async function valuesRefusal(productId: string, values: readonly string[], except?: string): Promise<ActionResult<never>> {
  const store = database()
  const [product] = await store.select({ optionNames: catalogProducts.optionNames }).from(catalogProducts).where(eq(catalogProducts.id, productId)).limit(1)
  if (!product) return refused(GONE)
  const others = await store
    .select({ optionValues: catalogVariants.optionValues })
    .from(catalogVariants)
    .where(except === undefined ? eq(catalogVariants.productId, productId) : and(eq(catalogVariants.productId, productId), ne(catalogVariants.id, except)))
  const problem = valuesProblem(product.optionNames, values)
  if (problem) return refused(problem)
  return refused(others.some((other) => sameValues(other.optionValues, values)) ? VALUES_TAKEN : SAVE_FAILED)
}

/**
 * Refuses (a ZodError, which `failureOf` answers as the marked field) values that are part of another value of
 * the product, or have another in them: the website finds a photo for a finish or size by the value's text (rule
 * 4 of the storefront feed). Reads the product's variants first, so a clash with a value already saved is told.
 * A product that already holds a clash is not blamed for it: only the new values are checked. `except` is a
 * variant being saved, whose own old values no longer count.
 */
async function notPartOfAnother(productId: string, incoming: readonly string[], field: 'values' | 'fill', except?: string): Promise<void> {
  const rows = await database()
    .select({ id: catalogVariants.id, optionValues: catalogVariants.optionValues })
    .from(catalogVariants)
    .where(eq(catalogVariants.productId, productId))
  const existing = rows.filter((row) => row.id !== except).flatMap((row) => row.optionValues)
  const had = rows.filter((row) => row.id === except).flatMap((row) => row.optionValues)
  z.object({
    [field]: z.unknown().superRefine((_, ctx) => {
      const problem = containedValuesProblem(existing, incoming, had)
      if (problem) ctx.addIssue({ code: 'custom', message: problem })
    }),
  }).parse({ [field]: null })
}

/**
 * A product's option names (two at most: Color, or Color and Size), and every variant's values with them, in one
 * statement behind the product's lock. Planned from the names as read (`optionChange`), and taken only while the
 * stored names are still those: one more name is added at the end, and every variant gets `fill` as its value
 * for it (required then); one fewer drops that place from every variant, refused when two would then be alike;
 * the same count renames, and no variant changes. Going to no options is refused that way too while more than
 * one variant exists.
 */
export async function saveOptionNames(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = namesSchema.parse(input)
    const store = database()
    const read = async () =>
      (await store.select({ optionNames: catalogProducts.optionNames }).from(catalogProducts).where(eq(catalogProducts.id, data.id)).limit(1))[0]?.optionNames
    const stored = await read()
    if (!stored) return refused(GONE)
    const change = optionChange(stored, data.names)
    if (change.kind === 'refused') return fail(change.message)
    const fill = data.fill === undefined || data.fill === '' ? null : data.fill
    if (change.kind === 'add' && fill === null) return fail(CHECK, { fill: FILL_NEEDED })
    if (change.kind === 'add' && fill !== null) await notPartOfAnother(data.id, [fill], 'fill')
    // A photo tied to a variant shows that variant's values: brought in step in the same transaction
    const written = await lockedWrite(lockProduct(data.id), writeOptionNames({ productId: data.id, stored, names: data.names, change, fill }), syncPhotoValues(sql`${data.id}`))
    if (!written.locked) return refused(GONE)
    if (Number(written.rows[0]?.saved) !== 1) {
      const now = await read()
      if (!now) return refused(GONE)
      return refused(JSON.stringify(now) === JSON.stringify(stored) ? WOULD_BE_ALIKE : OPTIONS_CHANGED)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * A new variant, last: one value for each option name, its price, its shipping weight or none, and for sale or
 * not. Refused when another variant of the product has the same values (trimmed, without case). Answers its id.
 */
export async function addVariant(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('products')
    const data = addVariantSchema.parse(input)
    await notPartOfAnother(data.productId, data.values, 'values')
    const newId = crypto.randomUUID()
    const written = await lockedWrite(lockProduct(data.productId), insertVariant({ id: newId, ...data }))
    if (!written.locked) return refused(GONE)
    if (written.rows.length === 0) return valuesRefusal(data.productId, data.values)
    revalidateOffice()
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * A variant's values and whether it is for sale; its price and weight too, only when sent (the product page sends
 * neither: savePrices sets prices, the Shipping card weights). Refused when another variant of the product has
 * the same values (trimmed, without case).
 */
export async function saveVariant(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = saveVariantSchema.parse(input)
    const [own] = await database().select({ productId: catalogVariants.productId }).from(catalogVariants).where(eq(catalogVariants.id, data.id)).limit(1)
    if (!own) return refused(VARIANT_GONE)
    await notPartOfAnother(own.productId, data.values, 'values', data.id)
    // A photo tied to it shows its values: brought in step in the same transaction
    const written = await lockedWrite(lockProductOfVariant(data.id), updateVariant(data), syncPhotoValues(sql`select v.product_id from catalog_variants v where v.id = ${data.id}`))
    if (!written.locked) return refused(VARIANT_GONE)
    if (written.rows.length === 0) {
      const [variant] = await database().select({ productId: catalogVariants.productId }).from(catalogVariants).where(eq(catalogVariants.id, data.id)).limit(1)
      if (!variant) return refused(VARIANT_GONE)
      return valuesRefusal(variant.productId, data.values, data.id)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** One place earlier or later among the product's variants. At either end it does nothing. */
export async function moveVariant(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = moveSchema.parse(input)
    const written = await lockedWrite(lockProductOfVariant(data.id), moveVariantRow(data.id, data.direction))
    if (!written.locked) return refused(VARIANT_GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Removes a variant, never the product's last one (counted in the delete itself). A photo tied to it is tied to
 * none. One already gone is fine.
 */
export async function removeVariant(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = byId.parse(input)
    const written = await lockedWrite(lockProductOfVariant(data.id), deleteVariant(data.id))
    if (written.rows.length === 0 && written.locked) {
      const [still] = await database().select({ id: catalogVariants.id }).from(catalogVariants).where(eq(catalogVariants.id, data.id)).limit(1)
      if (still) return refused(LAST_VARIANT)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * One price, set on the product's variants the scope names (pricing.ts): every one (a product whose colours all
 * cost the same has one price), the ones with a value of one option (a shelf's sizes), or one variant. One
 * statement behind the product's lock; nothing else of a variant changes. The feed still carries a price a variant.
 */
export async function savePrices(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = pricesSchema.parse(input)
    const written = await lockedWrite(lockProduct(data.productId), updatePrices(data.productId, data.scope, data.priceCents))
    if (!written.locked) return refused(GONE)
    // Nothing matched: the value or the variant the page showed is no longer the product's
    if (written.rows.length === 0) return refused(data.scope.kind === 'variant' ? VARIANT_GONE : OPTIONS_CHANGED)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * The one photo the website shows for a variant, on a product with one photo a colour: that photo then belongs
 * to the variant alone, and any other photo that belonged to it belongs to every option. Null is no photo. One
 * statement behind the product's lock; rows only. A photo that is another product's, the drawing, or gone is refused.
 */
export async function setVariantPhoto(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = variantPhotoSchema.parse(input)
    const written = await lockedWrite(lockProductOfVariant(data.variantId), setVariantPhotoRow(data))
    const answer = written.rows[0]
    if (!written.locked || Number(answer?.variant) !== 1) return refused(VARIANT_GONE)
    if (Number(answer?.allowed) !== 1) return refused(NOT_ITS_PHOTO)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

// Photos. The file is uploaded from the browser straight to the photo store (upload.ts, through the token
// route); addPhoto then records it, trusting the browser for the address and the picture's size alone. Every
// write is one transaction behind the product's lock, as the variants' are. Nothing deletes from the store, and
// moving a photo or saying what it belongs to changes rows only.

/**
 * Records a file the browser uploaded as the product's photo, placed last, with no alt text: the store is asked
 * about the address (with our token: only our store answers) and its pathname, type and size are the store's.
 * The file must sit in the product's own folder, `catalog/<product id>/`, so one uploaded for another product
 * cannot be recorded here. Answers the photo's id.
 */
export async function addPhoto(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('products')
    const data = addPhotoSchema.parse(input)
    // The store is blocked while the repo backup is on: never asked, whatever a stale page sends
    if (photoBackupOn({ PHOTO_BACKUP: process.env.PHOTO_BACKUP })) return fail(UPLOADS_PAUSED)
    if (!photoStoreConfigured()) return fail(NO_PHOTO_STORE)
    const file = await storedPhoto(data.url)
    if (!file || !file.pathname.startsWith(`catalog/${data.productId}/`)) return fail(NOT_IN_STORE)
    const newId = crypto.randomUUID()
    const written = await lockedWrite(
      lockProduct(data.productId),
      insertPhoto({ id: newId, productId: data.productId, url: file.url, pathname: file.pathname, width: data.width, height: data.height, contentType: file.contentType, bytes: file.bytes }),
    )
    if (!written.locked || written.rows.length === 0) return refused(GONE)
    revalidateOffice()
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * A photo's alt text, what it belongs to, and whether it is the product's dimensions drawing (at most one: setting
 * it here clears it on the others in the same statement; a drawing belongs to no variant). `variantId` is sent
 * only when what it belongs to is being changed (a variant, or null for every option): left out, what the photo is
 * tied to and what it shows are kept as they are (updatePhoto). A variant that is not the photo's product's own,
 * or is gone, is refused: That option is gone.
 */
export async function savePhoto(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = savePhotoSchema.parse(input)
    const written = await lockedWrite(lockProductOfPhoto(data.id), updatePhoto({ id: data.id, alt: data.alt, isDimensions: data.isDimensions, ...(data.isDimensions || data.variantId === undefined ? {} : { variantId: data.variantId }) }))
    if (!written.locked) return refused(PHOTO_GONE)
    if (written.rows.length === 0) {
      const [still] = await database().select({ id: catalogPhotos.id }).from(catalogPhotos).where(eq(catalogPhotos.id, data.id)).limit(1)
      return refused(still ? OPTION_GONE : PHOTO_GONE)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Puts a photo somewhere (PhotoPlace, photoOrder.ts). With no `box`: just before another photo of its product, or
 * last. With `box` (a variant, or null for every option): into that box, where a move to another box changes what
 * the photo belongs to and never its place, and `before` gives it a place among that box's photos by rearranging
 * them among the places they hold. So every move can be undone exactly from the page. Said by ids, so a move from
 * a page that is behind lands where it was meant or is refused (`before` gone, or not in that box: The photos have
 * changed.). One statement behind the product's lock; rows only, never a file.
 */
export async function placePhoto(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = placePhotoSchema.parse(input)
    if (data.before === data.id) return ok()
    const written = await lockedWrite(lockProductOfPhoto(data.id), placePhotoRow(data))
    const answer = written.rows[0]
    if (!written.locked) return refused(PHOTO_GONE)
    // The photo is there (the lock found its product), so what refused it is the box: not its product's variant, or it is the drawing
    if (Number(answer?.found) !== 1) return refused(OPTION_GONE)
    if (Number(answer?.placed) !== 1) return refused(PHOTOS_CHANGED)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Undo of the last photo move, said by the page that made it (PhotoUndo, photoOrder.ts): every photo back at the
 * position it had, the moved one tied to and showing what it did. Exact or not at all: it writes only while the
 * product's photos are still as the move left them, else it is refused (That photo has moved since.) and nothing
 * changes. What the photo showed is written only when each value is one of the product's own (restorePhotoRows).
 * One statement behind the product's lock; rows only, never a file.
 */
export async function undoPhotoMove(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = undoPhotoSchema.parse(input)
    const written = await lockedWrite(lockProductOfPhoto(data.id), restorePhotoRows(data))
    const answer = written.rows[0]
    if (!written.locked) return refused(PHOTO_GONE)
    if (Number(answer?.asleft) !== 1) return refused(MOVED_SINCE)
    // The rows are as the move left them, so what refused it is what the photo showed: a variant or a value the product no longer has
    if (Number(answer?.allowed) !== 1) return refused(OPTION_GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Removes a photo: its row only. The file stays in the store, where nothing is ever deleted. One already gone is fine. */
export async function removePhoto(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = byId.parse(input)
    await lockedWrite(lockProductOfPhoto(data.id), deletePhoto(data.id))
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
