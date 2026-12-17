import { foldCase, variantTitle } from './rules'

// How a product's prices are shown and set. Most products have one price: every colour costs the same, so the
// page shows one field and saving it sets every variant. A product whose prices really differ (a shelf's sizes)
// shows one price for each value of the option that sets it, or one for each variant when no single option does.
// The variants keep a price each in the database and in the website's feed; this is only how they are shown. Pure.

type Priced = { id: string; optionValues: readonly string[]; priceCents: number }

/** Which variants a price is set on: every one, the ones with a value of one option, or one variant. */
export type PriceScope = { kind: 'all' } | { kind: 'option'; at: number; value: string } | { kind: 'variant'; variantId: string }

/** One price as the page lists it: what it is for, what it is, and what saving it sets. */
export type PriceRow = { key: string; label: string; priceCents: number; scope: PriceScope }

export type PriceShape =
  /** Every variant costs the same: one price for the product. */
  | { kind: 'one'; priceCents: number }
  /** One option sets the price (`Size`): a price for each of its values. */
  | { kind: 'by'; name: string; rows: PriceRow[] }
  /** No single option sets it: a price for each variant. */
  | { kind: 'each'; rows: PriceRow[] }

const keyOf = (value: string | undefined) => foldCase((value ?? '').trim())

/**
 * A price for each value of the option at `at`, in the variants' order: what the page lists when prices are set by
 * that option. Null when two variants with one value cost differently (that option does not set the price), or a
 * variant has no value there.
 */
export function pricesBy(variants: readonly Priced[], at: number): PriceRow[] | null {
  return byOption(variants, at)
}

function byOption(variants: readonly Priced[], at: number): PriceRow[] | null {
  const rows = new Map<string, PriceRow>()
  for (const variant of variants) {
    const value = variant.optionValues[at]
    if (value === undefined) return null
    const key = keyOf(value)
    const row = rows.get(key)
    if (row === undefined) rows.set(key, { key: `option:${at}:${key}`, label: value, priceCents: variant.priceCents, scope: { kind: 'option', at, value } })
    else if (row.priceCents !== variant.priceCents) return null
  }
  return [...rows.values()]
}

/**
 * How to show a product's prices. One when they are all the same (a product with one variant always is). Else by
 * the first option that sets the price on its own, if one does. Else each variant its own.
 */
export function priceShape(optionNames: readonly string[], variants: readonly Priced[]): PriceShape {
  const first = variants[0]
  if (first === undefined || variants.every((variant) => variant.priceCents === first.priceCents)) return { kind: 'one', priceCents: first?.priceCents ?? 0 }
  for (let at = 0; at < optionNames.length; at++) {
    const rows = byOption(variants, at)
    if (rows) return { kind: 'by', name: optionNames[at], rows }
  }
  return {
    kind: 'each',
    rows: variants.map((variant) => ({ key: `variant:${variant.id}`, label: variantTitle(variant.optionValues), priceCents: variant.priceCents, scope: { kind: 'variant', variantId: variant.id } })),
  }
}
