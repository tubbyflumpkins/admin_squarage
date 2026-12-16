import { photoOptionValues } from '@/catalog/photoOptionValues'
import { RunnerError } from './migrations'

// The plan of the option_values backfill (storefront A1): for each photo, the option values it shows, by the
// website's own rules (src/catalog/photoOptionValues.ts). Pure: rows in, the updates and the per-product summary out.

export type BackfillRows = {
  products: Array<{ id: string; handle: string; optionNames: string[] }>
  variants: Array<{ id: string; productId: string; optionValues: string[]; position: number }>
  photos: Array<{ id: string; productId: string; pathname: string; isDimensions: boolean; variantId: string | null; optionValues: string[] }>
}

export type ProductSummary = {
  handle: string
  photos: number
  /** Photos that end with at least one value (counting a value already there). */
  withValues: number
  /** Photos that already held values: left as they are. */
  kept: number
  /** Option values (`Name: value`) that no photo shows. */
  withoutPhoto: string[]
}

export type BackfillPlan = {
  updates: Array<{ id: string; optionValues: string[] }>
  products: ProductSummary[]
}

export function planBackfill(rows: BackfillRows): BackfillPlan {
  const updates: BackfillPlan['updates'] = []
  const products: ProductSummary[] = []
  for (const product of rows.products) {
    const variants = rows.variants.filter((v) => v.productId === product.id).sort((a, b) => a.position - b.position)
    const options = product.optionNames.map((_, at) => {
      const values: string[] = []
      for (const v of variants) if (v.optionValues[at] !== undefined && !values.includes(v.optionValues[at])) values.push(v.optionValues[at])
      return values
    })
    const variantById = new Map(variants.map((v) => [v.id, v]))
    let withValues = 0
    let kept = 0
    const shown = new Set<string>()
    const photos = rows.photos.filter((p) => p.productId === product.id)
    for (const photo of photos) {
      let values: string[]
      if (photo.optionValues.length > 0) {
        // Already filled (by the owner or an earlier run): never overwritten
        values = photo.optionValues
        kept++
      } else {
        const variant = photo.variantId === null ? undefined : variantById.get(photo.variantId)
        values = photoOptionValues({
          pathname: photo.pathname,
          isDimensions: photo.isDimensions,
          variantValues: variant ? variant.optionValues : null,
          options,
        })
        if (values.length > 0) updates.push({ id: photo.id, optionValues: values })
      }
      if (values.length > 0) withValues++
      for (const value of values) shown.add(value)
    }
    products.push({
      handle: product.handle,
      photos: photos.length,
      withValues,
      kept,
      withoutPhoto: product.optionNames.flatMap((name, at) => options[at].filter((value) => !shown.has(value)).map((value) => `${name}: ${value}`)),
    })
  }
  return { updates, products }
}

/** The lines the script prints: counts and product handles only. */
export function summaryLines(plan: BackfillPlan): string[] {
  const lines: string[] = []
  for (const p of plan.products) {
    lines.push(`${p.handle}: ${p.withValues} of ${p.photos} photos show option values${p.kept ? ` (${p.kept} already held values, left as they are)` : ''}`)
    if (p.withoutPhoto.length > 0) lines.push(`  no photo for: ${p.withoutPhoto.join(', ')}`)
  }
  const total = plan.products.reduce((n, p) => n + p.photos, 0)
  lines.push(`${plan.updates.length} photos to fill, of ${total} photos in ${plan.products.length} products`)
  return lines
}

/**
 * The house rule of the writing scripts (import-shopify, carry-over): the copy is what .env.local names, and
 * production only with `--production` and a connection given in the command's own environment. Throws before
 * anything is read; the caution is returned for a run that is not reading .env.local without saying so.
 */
export function productionCheck(args: readonly string[], source: '.env.local' | 'environment'): string | null {
  const production = args.includes('--production')
  if (production && source === '.env.local') {
    throw new RunnerError("--production, but DATABASE_URL came from .env.local, which is the copy. Nothing read. Give production's DATABASE_URL in this command's environment.")
  }
  return !production && source === 'environment' ? 'Caution: this run is not reading .env.local. If this database is production, add --production.' : null
}
