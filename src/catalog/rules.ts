import { formatMoney } from '@/kit/money'

/** The longest a product's handle may be (the column's own limit). */
export const HANDLE_MAX = 200

// Letters that no accent folding splits into a plain letter and a mark
const LIGATURES: Record<string, string> = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', đ: 'd', ð: 'd', þ: 'th', ł: 'l', ı: 'i' }

/** The part of a handle no longer than `max`, cut where it fits and never ending on a hyphen. */
function cut(handle: string, max: number): string {
  return handle.slice(0, max).replace(/-+$/, '')
}

/**
 * A handle made from a title: lower case, accents folded, anything else between words a single hyphen, none at
 * either end, at most 200 characters. `The Short Corner` is `the-short-corner`, `Mateo Posé` is `mateo-pose`.
 * A title of only symbols or spaces gives ''.
 */
export function slugOf(title: string): string {
  const folded = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .replace(/[ßæœøđðþłı]/g, (letter) => LIGATURES[letter])
  return cut(folded.replace(/[^a-z0-9]+/g, '-').replace(/^-+/, ''), HANDLE_MAX)
}

const HANDLE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** What is wrong with a handle a person typed, or null: lower-case letters and numbers, joined by single hyphens. */
export function handleProblem(handle: string): string | null {
  if (handle === '') return 'Give it an address.'
  if (handle.length > HANDLE_MAX) return `Keep the address under ${HANDLE_MAX} characters.`
  if (!HANDLE.test(handle)) return 'Use lower-case letters and numbers, with single hyphens between words.'
  return null
}

/**
 * The `n`th handle to try for a base: the base itself first, then `base-2`, `base-3`, …. A long base is cut so
 * the number still fits in 200 characters.
 */
export function numberedHandle(base: string, n: number): string {
  if (n <= 1) return base
  const suffix = `-${n}`
  return `${cut(base, HANDLE_MAX - suffix.length)}${suffix}`
}

/** The first of `base`, `base-2`, `base-3`, … that is not in `taken`. */
export function firstFreeHandle(base: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const handle = numberedHandle(base, n)
    if (!taken.has(handle)) return handle
  }
}

/** A variant's name from its option values: `Green / Large`, or `Default` for a product with no options. */
export function variantTitle(values: readonly string[]): string {
  return values.length === 0 ? 'Default' : values.join(' / ')
}

/** What a product costs: `$450`, or `$350 to $550` when its variants differ. Nothing for no prices. */
export function priceLine(prices: readonly number[]): string {
  if (prices.length === 0) return ''
  const low = Math.min(...prices)
  const high = Math.max(...prices)
  return low === high ? formatMoney(low) : `${formatMoney(low)} to ${formatMoney(high)}`
}
