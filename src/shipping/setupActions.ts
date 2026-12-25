'use server'

import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { catalogProducts } from '@/db/schema'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { lockProduct } from '@/catalog/statements'
import { checkSetup } from './shippingSetup'
import { clearOverrides, writeSetup } from './setupStatements'

// The Shipping card's two writes, on a product's page. Admins only (section products), as the rest of the
// catalog. A save is checked by `checkSetup` (the same check the card runs first) and written in one batch:
// the product's row locked, then one statement that writes the product and its variants together.

const id = z.string().min(1).max(255)
const measure = z.number().finite().nullable()
const boxSchema = z.strictObject({ lengthIn: measure, widthIn: measure, heightIn: measure, weightLb: measure, buyUrl: z.string().max(2000).optional() })
const setupSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    id,
    kind: z.literal('parcel'),
    differBy: z.number().int().min(0).max(9).nullable(),
    groups: z.array(z.strictObject({ value: z.string().max(255).nullable(), boxes: z.array(boxSchema).max(100) })).max(100),
  }),
  z.strictObject({ id, kind: z.literal('freight'), priceCents: z.number().finite().nullable() }),
])
const byId = z.object({ id })

const CHECK = 'Check the marked fields.'
const GONE = 'That product is gone.'
const OPTIONS_CHANGED = 'The options have changed. Close this and look again.'

type Row = Record<string, unknown>

function database() {
  if (!db) throw new Error('No database: shipping cannot be saved.')
  return db
}

/** One transaction: the product's lock, then the write. Hands back what each answered. */
async function lockedWrite(productId: string, write: ReturnType<typeof writeSetup>): Promise<{ locked: boolean; rows: Row[] }> {
  const store = database()
  const [held, answer] = (await store.batch([store.execute(lockProduct(productId)), store.execute(write)])) as { rows: Row[] }[]
  return { locked: held.rows.length > 0, rows: answer.rows }
}

/**
 * A product's shipping: boxes (one list, or one list for each value of one option) or one freight price. The
 * product and its variants are written together. Boxes the carriers cannot take, a measure out of bounds and a
 * variant the lists do not cover are refused with nothing written. Freight, and boxes that do not differ, clear
 * every variant's own value, so none is left to shadow the product's.
 */
export async function saveProductShipping(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const data = setupSchema.parse(input)
    const checked = checkSetup(data.kind === 'freight' ? { kind: 'freight', priceCents: data.priceCents } : { kind: 'parcel', differBy: data.differBy, groups: data.groups })
    if (!checked.ok) return fail(CHECK, checked.fields)
    const written = await lockedWrite(data.id, writeSetup(data.id, checked.plan))
    if (!written.locked) return fail(GONE)
    if (Number(written.rows[0]?.saved) !== 1) {
      // Only a variant the lists do not cover takes nothing from a product that is there; the page is stale
      const [still] = await database().select({ id: catalogProducts.id }).from(catalogProducts).where(eq(catalogProducts.id, data.id)).limit(1)
      revalidateOffice()
      return fail(still ? OPTIONS_CHANGED : GONE)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** "Start over" on a product whose variants were set one by one: every variant's own value is removed; the product's own stays. */
export async function clearVariantShipping(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('products')
    const { id: productId } = byId.parse(input)
    const store = database()
    const [held] = (await store.batch([store.execute(lockProduct(productId)), store.execute(clearOverrides(productId))])) as { rows: Row[] }[]
    if (held.rows.length === 0) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
