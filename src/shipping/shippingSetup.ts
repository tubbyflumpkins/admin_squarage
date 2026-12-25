import { variantTitle } from '@/catalog/rules'
import { buyUrlProblem, MAX_BOXES, MAX_FREIGHT_CENTS, MAX_SIDE_IN, MAX_WEIGHT_LB, parseProductShipping, productShippingSchema, resolveShipping, type Box, type ParcelBox, type ProductShipping } from './productShipping'

// The shipping set-up screens' rules, pure (no database, no React): the carriers' limits on a box, the size
// text of a product read as sides, the suggestion made from what Shopify had, what a product's stored shipping
// means to the card (one list of boxes, a list for each value of one option, freight, or "by hand"), what a
// save checks and what it writes, and the state a product shows on the list. The card, its action and the list
// share these, so what a person is told is what the server decides.

// ---------------------------------------------------------------------------------------------------------
// The carriers' limits

/** UPS and FedEx take no parcel whose longest side plus girth (twice the sum of the other two sides) is over this. */
export const MAX_LENGTH_PLUS_GIRTH_IN = 165

export const TOO_BIG = 'Too big for UPS or FedEx. Use Freight, or enter the flat-packed boxes.'

export type BoxSize = { lengthIn: number; widthIn: number; heightIn: number; weightLb: number }

/**
 * Whether a box is past what UPS or FedEx carry, said in words, or null. Past means a longest side over 108 in, a
 * longest side plus girth over 165 in, or a weight over 150 lb; a box exactly at a limit goes.
 */
export function parcelLimitProblem(box: BoxSize): string | null {
  const sides = [box.lengthIn, box.widthIn, box.heightIn].sort((a, b) => b - a)
  const [longest, second, third] = sides
  const girth = 2 * (second + third)
  if (longest > MAX_SIDE_IN || longest + girth > MAX_LENGTH_PLUS_GIRTH_IN || box.weightLb > MAX_WEIGHT_LB) return TOO_BIG
  return null
}

// ---------------------------------------------------------------------------------------------------------
// A box as it is typed, and what is wrong with it

/** A box as typed: text, so a half-typed number is never lost. `buyUrl` is the page the box is bought on, left out when there is none. */
export type BoxText = { length: string; width: string; height: string; weight: string; buyUrl?: string }
export const BLANK_BOX: BoxText = { length: '', width: '', height: '', weight: '' }

const boxWords = (box: BoxText) => `${box.length} × ${box.width} × ${box.height} in, ${box.weight} lb`

/**
 * An order's boxes as the products give them, in a line or a few: "1 box, 40 × 20 × 8 in, 35 lb, from the
 * product". Several alike are said once ("3 boxes, each ..."); several that differ get a line each under a first
 * line that counts them. `products` is how many of the order's lines gave boxes: more than one, and it reads
 * "from the products". No box gives no line.
 */
export function boxesInWords(boxes: readonly BoxText[], products = 1): string[] {
  if (boxes.length === 0) return []
  const from = products > 1 ? 'from the products' : 'from the product'
  if (boxes.length === 1) return [`1 box, ${boxWords(boxes[0])}, ${from}`]
  const alike = boxes.every((box) => boxWords(box) === boxWords(boxes[0]))
  if (alike) return [`${boxes.length} boxes, each ${boxWords(boxes[0])}, ${from}`]
  return [`${boxes.length} boxes, ${from}`, ...boxes.map((box, at) => `Box ${at + 1}: ${boxWords(box)}`)]
}

export const BOX_FIELDS = ['lengthIn', 'widthIn', 'heightIn', 'weightLb'] as const
export type BoxField = (typeof BOX_FIELDS)[number]
const FIELD_WORD: Record<BoxField, string> = { lengthIn: 'length', widthIn: 'width', heightIn: 'height', weightLb: 'weight' }

/** What a measure typed reads as: a number, or null for blank or anything that is not a plain number. */
export function parseMeasure(text: string): number | null {
  const trimmed = text.trim()
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : null
}

/** A number as it is typed back: no trailing zeros. */
const textOf = (value: number): string => String(value)

export const boxTextOf = (box: Box | ParcelBox): BoxText => ({
  length: textOf(box.lengthIn),
  width: textOf(box.widthIn),
  height: textOf(box.heightIn),
  weight: textOf(box.weightLb),
  ...('buyUrl' in box && box.buyUrl ? { buyUrl: box.buyUrl } : {}),
})

/** A box with each measure read from the text, null where it is blank or not a number. A blank link is no link. */
export type BoxInput = { lengthIn: number | null; widthIn: number | null; heightIn: number | null; weightLb: number | null; buyUrl?: string }
export const boxInputOf = (box: BoxText): BoxInput => ({
  lengthIn: parseMeasure(box.length),
  widthIn: parseMeasure(box.width),
  heightIn: parseMeasure(box.height),
  weightLb: parseMeasure(box.weight),
  ...(box.buyUrl?.trim() ? { buyUrl: box.buyUrl.trim() } : {}),
})

/**
 * What a box's link is called: "Uline S-19096, 48 x 12 x 6 Long Corrugated Boxes" from a Uline product page (the
 * words are in its address), the site's name for any other, null when it is not an address a link may open.
 */
export function buyLabel(url: string): string | null {
  if (buyUrlProblem(url) !== null) return null
  const { hostname, pathname } = new URL(url)
  const site = hostname.replace(/^www\./, '')
  if (site !== 'uline.com') return site
  const parts = pathname.split('/').filter(Boolean)
  const model = parts.find((part) => /^[SH]-\d+[A-Z]*$/i.test(part))
  if (model === undefined) return 'Uline'
  const last = parts[parts.length - 1]
  const words = /^\d+-/.test(last) ? `, ${last.replace(/-/g, ' ')}` : ''
  return `Uline ${model.toUpperCase()}${words}`
}

/** What is wrong with one box: a message for each measure and for its link, and one for the box as a whole (the carriers' limit). */
export type BoxProblems = { fields: Partial<Record<BoxField | 'buyUrl', string>>; box?: string }

/** The first schema message for one measure of a box that is a number but out of bounds, or undefined. */
function boundProblem(field: BoxField, value: number): string | undefined {
  const parsed = productShippingSchema.safeParse({ kind: 'parcel', boxes: [{ lengthIn: 1, widthIn: 1, heightIn: 1, weightLb: 1, [field]: value }] })
  if (parsed.success) return undefined
  return parsed.error.issues.find((issue) => issue.path[2] === field)?.message
}

/** What is wrong with a box, or null when it is fine. The limit of the carriers is said first, for a measure past it. */
export function boxProblems(box: BoxInput): BoxProblems | null {
  const fields: BoxProblems['fields'] = {}
  const link = box.buyUrl === undefined ? null : buyUrlProblem(box.buyUrl)
  if (link !== null) fields.buyUrl = link
  for (const field of BOX_FIELDS) if (box[field] === null) fields[field] = `Enter the ${FIELD_WORD[field]}.`
  if (Object.keys(fields).length > 0) return { fields }
  const size = box as BoxSize
  const limit = parcelLimitProblem(size)
  if (limit !== null) return { fields: {}, box: limit }
  for (const field of BOX_FIELDS) {
    const message = boundProblem(field, size[field])
    if (message) fields[field] = message
  }
  return Object.keys(fields).length > 0 ? { fields } : null
}

// ---------------------------------------------------------------------------------------------------------
// What a save is asked to write, and the check of it

/** One list of boxes: the product's own (`value: null`), or the list for one value of the option it differs by. */
export type GroupInput = { value: string | null; boxes: BoxInput[] }

/** What the card sends: boxes (one list, or one for each value of one option, `differBy` the option's place) or one freight price. */
export type SetupInput =
  | { kind: 'parcel'; differBy: number | null; groups: GroupInput[] }
  | { kind: 'freight'; priceCents: number | null }

/** A checked save: the value the product holds, and the lists the variants are given (none: their overrides are cleared). */
export type SetupPlan = {
  product: ProductShipping
  differBy: number | null
  /** One for each value of the option, the first of which the product's own value is. Empty when the variants have no override. */
  groups: { value: string; shipping: ProductShipping }[]
}

export type SetupCheck = { ok: true; plan: SetupPlan } | { ok: false; fields: Record<string, string> }

/** The key of a box's, or a group's, problem in the answer: `groups.0.boxes.1.lengthIn`, `groups.0.boxes.1` (the whole box), `groups.0` (the list). */
export const groupKey = (group: number) => `groups.${group}`
export const boxKey = (group: number, box: number, field?: BoxField | 'buyUrl') => `groups.${group}.boxes.${box}${field ? `.${field}` : ''}`
export const PRICE_KEY = 'priceCents'

const PRICE_PROBLEM = 'Enter the price in dollars and cents.'
const MAX_GROUPS = 50

/** Checks a save as the card means it. The server runs the same check on what it is sent; a client runs it first to mark the fields. */
export function checkSetup(input: SetupInput): SetupCheck {
  if (input.kind === 'freight') {
    const cents = input.priceCents
    const fail = (message: string): SetupCheck => ({ ok: false, fields: { [PRICE_KEY]: message } })
    if (cents === null) return fail('Enter the price.')
    if (!Number.isInteger(cents)) return fail(PRICE_PROBLEM)
    if (cents < 0) return fail('The price cannot be below $0.')
    if (cents > MAX_FREIGHT_CENTS) return fail('Keep the price to $100,000 or less.')
    const product = productShippingSchema.safeParse({ kind: 'freight', priceCents: cents })
    if (!product.success) return fail(PRICE_PROBLEM)
    return { ok: true, plan: { product: product.data, differBy: null, groups: [] } }
  }

  const fields: Record<string, string> = {}
  const { groups, differBy } = input
  if (groups.length === 0 || groups.length > MAX_GROUPS) return { ok: false, fields: { [groupKey(0)]: 'Add at least one box.' } }
  if (differBy === null && (groups.length !== 1 || groups[0].value !== null)) return { ok: false, fields: { [groupKey(0)]: 'Add at least one box.' } }
  if (differBy !== null && groups.some((group) => group.value === null)) return { ok: false, fields: { [groupKey(0)]: 'Pick what the boxes differ by again.' } }
  if (differBy !== null && new Set(groups.map((group) => group.value)).size !== groups.length) return { ok: false, fields: { [groupKey(0)]: 'Pick what the boxes differ by again.' } }

  const checked: { value: string | null; shipping: ProductShipping }[] = []
  groups.forEach((group, g) => {
    if (group.boxes.length === 0) fields[groupKey(g)] = 'Add at least one box.'
    else if (group.boxes.length > MAX_BOXES) fields[groupKey(g)] = `At most ${MAX_BOXES} boxes.`
    let clean = true
    group.boxes.forEach((box, b) => {
      const problems = boxProblems(box)
      if (problems === null) return
      clean = false
      for (const [field, message] of Object.entries(problems.fields)) fields[boxKey(g, b, field as BoxField | 'buyUrl')] = message
      if (problems.box) fields[boxKey(g, b)] = problems.box
    })
    if (!clean || group.boxes.length === 0 || group.boxes.length > MAX_BOXES) return
    const parsed = productShippingSchema.safeParse({ kind: 'parcel', boxes: group.boxes })
    if (!parsed.success) fields[groupKey(g)] = parsed.error.issues[0]?.message ?? 'Check the boxes.'
    else checked.push({ value: group.value, shipping: parsed.data })
  })
  if (Object.keys(fields).length > 0) return { ok: false, fields }
  return {
    ok: true,
    plan: {
      product: checked[0].shipping,
      differBy,
      groups: differBy === null ? [] : checked.map((group) => ({ value: group.value as string, shipping: group.shipping })),
    },
  }
}

// ---------------------------------------------------------------------------------------------------------
// What a product's stored shipping means to the card

export type StoredVariant = { id: string; optionValues: string[]; shipping: unknown }
export type StoredProduct = { optionNames: string[]; shipping: unknown; variants: readonly StoredVariant[] }

export type StoredMode =
  | { mode: 'unset' }
  | { mode: 'freight'; priceCents: number }
  | { mode: 'same'; boxes: Box[] }
  | { mode: 'by'; optionIndex: number; groups: { value: string; boxes: Box[] }[] }
  | { mode: 'hand'; rows: { id: string; title: string; summary: string }[] }

const isParcel = (shipping: ProductShipping | null): shipping is Extract<ProductShipping, { kind: 'parcel' }> => shipping?.kind === 'parcel'

/** The distinct values of one option, in the order the variants first have them. */
export function optionValuesOf(variants: readonly { optionValues: string[] }[], optionIndex: number): string[] {
  const seen: string[] = []
  for (const variant of variants) {
    const value = variant.optionValues[optionIndex]
    if (value !== undefined && !seen.includes(value)) seen.push(value)
  }
  return seen
}

/** What a value that is stored says in a few words: the boxes or the price, for a row set by hand. */
export function summaryOf(shipping: unknown): string {
  if (shipping === null || shipping === undefined) return "Uses the product's shipping"
  const parsed = parseProductShipping(shipping)
  if (parsed === null) return 'Not valid'
  if (parsed.kind === 'freight') return `Freight, ${dollars(parsed.priceCents)}`
  return `${parsed.boxes.length} ${parsed.boxes.length === 1 ? 'box' : 'boxes'}, ${weightText(parsed.boxes.reduce((sum, box) => sum + box.weightLb, 0))}`
}

const dollars = (cents: number) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`
const weightText = (pounds: number) => `${Math.round(pounds * 10) / 10} lb`

/**
 * What the stored shipping is, to the card. No override on any variant: the product's own value (boxes, freight, or
 * not set). Overrides on the variants: "by an option" when every variant has a valid boxes override, the overrides
 * agree within each value of exactly one option, and the product's own is not freight; anything else is "by hand",
 * which the card shows and does not edit.
 */
export function storedModeOf(product: StoredProduct): StoredMode {
  const own = parseProductShipping(product.shipping)
  const overridden = product.variants.some((variant) => variant.shipping !== null && variant.shipping !== undefined)
  if (!overridden) {
    if (own === null) return { mode: 'unset' }
    return own.kind === 'freight' ? { mode: 'freight', priceCents: own.priceCents } : { mode: 'same', boxes: own.boxes }
  }

  const byHand = (): StoredMode => ({
    mode: 'hand',
    rows: product.variants.map((variant) => ({ id: variant.id, title: variantTitle(variant.optionValues), summary: summaryOf(variant.shipping) })),
  })
  if (own?.kind === 'freight') return byHand()
  const parsed = product.variants.map((variant) => ({ variant, shipping: parseProductShipping(variant.shipping) }))
  if (parsed.some((one) => !isParcel(one.shipping))) return byHand()

  const candidates: number[] = []
  product.optionNames.forEach((_, index) => {
    const seen = new Map<string, string>()
    const agrees = parsed.every(({ variant, shipping }) => {
      const value = variant.optionValues[index]
      if (value === undefined) return false
      const key = JSON.stringify(shipping)
      const first = seen.get(value)
      if (first === undefined) seen.set(value, key)
      return first === undefined || first === key
    })
    if (agrees) candidates.push(index)
  })
  if (candidates.length !== 1) return byHand()
  const optionIndex = candidates[0]
  const groups = optionValuesOf(product.variants, optionIndex).map((value) => {
    const one = parsed.find(({ variant }) => variant.optionValues[optionIndex] === value)
    return { value, boxes: (one!.shipping as Extract<ProductShipping, { kind: 'parcel' }>).boxes }
  })
  return { mode: 'by', optionIndex, groups }
}

// ---------------------------------------------------------------------------------------------------------
// The suggestion from Shopify

/** A plain size, "28 x 18 x 29 inches", as three sides in inches; null for anything else (a unit left out, lines, a sentence). */
export function parseSizeText(text: string): [number, number, number] | null {
  const number = String.raw`(\d+(?:\.\d+)?|\.\d+)`
  // Spaces and tabs only, a few at a time: never a line break, and nothing long to scan
  const gap = String.raw`[ \t]{0,3}`
  const unit = String.raw`(in\.?|inch|inches|"|”|″|ft\.?|feet|foot|'|′)`
  const pattern = new RegExp(String.raw`^${number}${gap}${unit}?${gap}[x×]${gap}${number}${gap}${unit}?${gap}[x×]${gap}${number}${gap}${unit}$`, 'i')
  const match = pattern.exec(text.trim())
  if (!match) return null
  const kinds = [match[2], match[4], match[6]].filter((u): u is string => u !== undefined).map((u) => (/^(ft|feet|foot|'|′)/i.test(u) ? 'ft' : 'in'))
  if (new Set(kinds).size !== 1) return null
  const factor = kinds[0] === 'ft' ? 12 : 1
  const sides = [match[1], match[3], match[5]].map((n) => Number(n) * factor)
  if (sides.some((side) => !(side > 0))) return null
  return sides as [number, number, number]
}

const roundTenth = (value: number) => Math.round(value * 10) / 10

/** What the card opens with for a product whose shipping was never set. Not stored. */
export type Suggestion = { differBy: number | null; groups: { value: string | null; box: BoxText }[] }

/**
 * A box for a product Shopify knew: its weight (from the variants' `weight_lb`), and its sides from the size text
 * plus 2 in each when that is a plain size (blank otherwise). Weights that differ and line up with exactly one
 * option (each value of it has one weight) open "by" that option, one box for each value; weights that differ and
 * line up with none or with more than one open as one box with no weight (not a guess). A weight of 0 or none is blank.
 */
export function suggestionFor(product: { sizeText: string; optionNames: string[]; variants: readonly { optionValues: string[]; weightLb: number | null }[] }): Suggestion {
  const sides = parseSizeText(product.sizeText)
  const size = sides === null ? { length: '', width: '', height: '' } : { length: textOf(roundTenth(sides[0] + 2)), width: textOf(roundTenth(sides[1] + 2)), height: textOf(roundTenth(sides[2] + 2)) }
  const weightOf = (lb: number | null) => (lb !== null && lb > 0 ? textOf(lb) : '')
  const alone = (weight: string): Suggestion => ({ differBy: null, groups: [{ value: null, box: { ...size, weight } }] })

  const weights = product.variants.map((variant) => weightOf(variant.weightLb))
  const distinct = new Set(weights)
  if (distinct.size <= 1) return alone(weights[0] ?? '')

  const lineUp: number[] = []
  product.optionNames.forEach((_, index) => {
    const byValue = new Map<string, string>()
    const consistent = product.variants.every((variant, at) => {
      const value = variant.optionValues[index]
      if (value === undefined) return false
      const seen = byValue.get(value)
      if (seen === undefined) byValue.set(value, weights[at])
      return seen === undefined || seen === weights[at]
    })
    if (consistent) lineUp.push(index)
  })
  if (lineUp.length !== 1) return alone('')
  const index = lineUp[0]
  return {
    differBy: index,
    groups: optionValuesOf(product.variants, index).map((value) => ({
      value,
      box: { ...size, weight: weights[product.variants.findIndex((variant) => variant.optionValues[index] === value)] },
    })),
  }
}

// ---------------------------------------------------------------------------------------------------------
// The words under a list of boxes

/** "Ships as 2 boxes, 70 lb in all." for the boxes typed so far; the weight only when each is a number. */
export function meaningLine(boxes: readonly BoxText[]): string {
  const count = boxes.length
  const words = `${count} ${count === 1 ? 'box' : 'boxes'}`
  const weights = boxes.map((box) => parseMeasure(box.weight))
  const known = weights.length > 0 && weights.every((weight): weight is number => weight !== null)
  const total = known ? weights.reduce((sum, weight) => sum + weight, 0) : null
  const weight = total === null ? '' : count === 1 ? `, ${weightText(total)}` : `, ${weightText(total)} in all`
  return `Ships as ${words}${weight}. Each one a customer buys ships as ${count === 1 ? 'this box' : 'these boxes'}.`
}

// ---------------------------------------------------------------------------------------------------------
// The list

export type ShippingState = 'parcel' | 'freight' | 'mixed' | 'not_set'

/**
 * A product's shipping as the checkout would find it: every variant resolved (its own override, else the
 * product's). All boxes: parcel; all freight: freight; both: mixed; any variant with none, or no variant: not set.
 */
export function shippingStateOf(productValue: unknown, variantValues: readonly unknown[]): ShippingState {
  if (variantValues.length === 0) return 'not_set'
  const kinds = new Set<string>()
  for (const value of variantValues) {
    const resolved = resolveShipping(value, productValue)
    if (resolved === null) return 'not_set'
    kinds.add(resolved.kind)
  }
  return kinds.size > 1 ? 'mixed' : kinds.has('freight') ? 'freight' : 'parcel'
}

export const STATE_WORDS: Record<ShippingState, string> = { parcel: 'Boxes', freight: 'Freight', mixed: 'Boxes and freight', not_set: 'Shipping not set' }

/** The line above the list: how many products on the website have no shipping (`lead`, which links to the first of them), and what it means; null when none. */
export function unsetNote(products: readonly { id: string; onWebsite: boolean; state: ShippingState }[]): { lead: string; rest: string; firstId: string } | null {
  const unset = products.filter((product) => product.onWebsite && product.state === 'not_set')
  if (unset.length === 0) return null
  const count = unset.length
  return count === 1
    ? { firstId: unset[0].id, lead: '1 product on the website has no shipping set.', rest: "It can't be bought until it does." }
    : { firstId: unset[0].id, lead: `${count} products on the website have no shipping set.`, rest: "They can't be bought until they do." }
}
