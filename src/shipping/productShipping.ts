import { z } from 'zod'

// How a product ships, as data: `catalog_products.shipping`, with an optional override on a variant
// (`catalog_variants.shipping`). Pure, no database. Either parcels (carrier rates are asked for each box) or
// freight (a flat price per unit). A product with neither is "not set" and cannot be priced.

/** The biggest side of a box in inches, its heaviest weight in pounds, and the most boxes one product may have. */
export const MAX_SIDE_IN = 108
export const MAX_WEIGHT_LB = 150
export const MAX_BOXES = 10
/** The dearest freight price: $100,000.00. */
export const MAX_FREIGHT_CENTS = 10_000_000

/** A number above 0 and at most `max`, with no more than one decimal place. */
const measure = (max: number, what: string) =>
  z
    .number({ error: `${what} must be a number.` })
    .gt(0, `${what} must be above 0.`)
    .max(max, `${what} must be at most ${max}.`)
    .refine((value) => Math.abs(value * 10 - Math.round(value * 10)) < 1e-9, `${what} may have one decimal place.`)

/** The longest address of a page to buy a box on. */
export const MAX_BUY_URL = 500

/** The page a box is bought on, or nothing: https only, so a stored address is always one a link may open. */
export function buyUrlProblem(text: string): string | null {
  if (text.length > MAX_BUY_URL) return `Keep the link under ${MAX_BUY_URL} characters.`
  try {
    return new URL(text).protocol === 'https:' ? null : 'The link must start with https://.'
  } catch {
    return 'The link must start with https://.'
  }
}

const boxSchema = z.strictObject({
  lengthIn: measure(MAX_SIDE_IN, 'Length'),
  widthIn: measure(MAX_SIDE_IN, 'Width'),
  heightIn: measure(MAX_SIDE_IN, 'Height'),
  weightLb: measure(MAX_WEIGHT_LB, 'Weight'),
  /** Where the studio buys this box. For the office only: it never reaches a carrier, a checkout or the website. */
  buyUrl: z
    .string()
    .superRefine((text, ctx) => {
      const problem = buyUrlProblem(text)
      if (problem !== null) ctx.addIssue({ code: 'custom', message: problem })
    })
    .optional(),
})

export const productShippingSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('parcel'), boxes: z.array(boxSchema).min(1, 'Add at least one box.').max(MAX_BOXES, `At most ${MAX_BOXES} boxes.`) }),
  z.strictObject({
    kind: z.literal('freight'),
    priceCents: z.number({ error: 'Freight price must be a number.' }).int('Freight price must be whole cents.').min(0).max(MAX_FREIGHT_CENTS),
  }),
])

export type Box = z.infer<typeof boxSchema>
/** A box as a carrier is told of it: its measures alone. */
export type ParcelBox = Omit<Box, 'buyUrl'>
export type ProductShipping = z.infer<typeof productShippingSchema>

/** What a stored value means: the shipping it holds, or null (not set) for null, undefined or anything the schema refuses. */
export function parseProductShipping(stored: unknown): ProductShipping | null {
  const parsed = productShippingSchema.safeParse(stored)
  return parsed.success ? parsed.data : null
}

/**
 * How one frozen line ships: the variant's value if it is set, else the product's, else null (not set). A
 * variant's value that is set but not valid is not set (never the product's: the override was meant to differ).
 */
export function resolveShipping(variantValue: unknown, productValue: unknown): ProductShipping | null {
  if (variantValue !== null && variantValue !== undefined) return parseProductShipping(variantValue)
  return parseProductShipping(productValue)
}

/** What a rate source reads of a line once its shipping is resolved. */
export type ShippedLine = { quantity: number; shipping: ProductShipping | null }

/** The stored shipping of the rows a frozen line points at, by id. */
export type ShippingRows = {
  variants: ReadonlyMap<string, unknown>
  products: ReadonlyMap<string, unknown>
}

/** Resolves frozen lines against the rows they point at. A line with no ids (a custom link's) is not set. */
export function shippedLines(lines: readonly { variantId: string | null; productId: string | null; quantity: number }[], rows: ShippingRows): ShippedLine[] {
  return lines.map((line) => ({
    quantity: line.quantity,
    shipping: resolveShipping(line.variantId === null ? null : rows.variants.get(line.variantId), line.productId === null ? null : rows.products.get(line.productId)),
  }))
}

/** The boxes of `quantity` units of a parcel product: its boxes, n times over, measures only (where a box is bought stays on the product). */
export function boxesFor(shipping: Extract<ProductShipping, { kind: 'parcel' }>, quantity: number): ParcelBox[] {
  const parcels = shipping.boxes.map(({ lengthIn, widthIn, heightIn, weightLb }) => ({ lengthIn, widthIn, heightIn, weightLb }))
  return Array.from({ length: quantity }, () => parcels).flat()
}
