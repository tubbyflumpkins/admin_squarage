import { formatMoney } from '@/kit/money'

/** The longest a product's handle may be (the column's own limit). */
export const HANDLE_MAX = 200

/** The longest a product's title may be (the column's own limit). */
export const TITLE_MAX = 200

/** The longest a collection's title or handle may be (the columns' own limit). */
export const COLLECTION_TEXT_MAX = 100

/** The most tags a product may have, and the longest one may be. */
export const TAGS_MAX = 50
export const TAG_MAX = 100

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

/** `handleProblem` within a column of `max` characters (a collection's is 100, a product's 200). */
export function handleProblemWithin(handle: string, max: number): string | null {
  return handle.length > max ? `Keep the address under ${max} characters.` : handleProblem(handle)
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

/**
 * An order line's title when it is picked from the products: the product's title, then the variant's values
 * (`The Chuck, Yellow`; `The Shoe Rack, Oak / Large`), or the bare title for a variant with none. The insert
 * writes it in SQL (`lineTitleOf` in src/orders/statements.ts; the browser spec holds the two equal): change both together.
 */
export function lineTitle(productTitle: string, values: readonly string[]): string {
  return values.length === 0 ? productTitle : `${productTitle}, ${values.join(' / ')}`
}

/** What a product costs: `$450`, or `$350 to $550` when its variants differ. Nothing for no prices. */
export function priceLine(prices: readonly number[]): string {
  if (prices.length === 0) return ''
  const low = Math.min(...prices)
  const high = Math.max(...prices)
  return low === high ? formatMoney(low) : `${formatMoney(low)} to ${formatMoney(high)}`
}

/** The most option names a product has: Color, or Color and Size. */
export const MAX_OPTIONS = 2

/** The longest an option's name or value may be. */
export const OPTION_TEXT_MAX = 100

/**
 * The characters JavaScript's `trim` takes off either end. The database trims the same ones (statements.ts
 * builds its pattern from this), so the two compare values alike.
 */
export const TRIMMED = '\\u0009-\\u000D\\u0020\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF'

/**
 * Lower case as the database's `lower` gives it (its builtin C.UTF-8): each letter on its own, so no final
 * sigma, and a dotted capital I is a plain i. Plain `toLowerCase` differs from it there.
 */
export function foldCase(text: string): string {
  return Array.from(text, (letter) => (letter === 'İ' ? 'i' : letter.toLowerCase())).join('')
}

/** One value as two are compared: trimmed and without case. */
const keyOf = (value: string) => foldCase(value.trim())

/**
 * Whether two variants' option values are the same: the same number, each the same in its place, trimmed and
 * without case. The database compares them by the same rule (`sameValuesSql` in statements.ts; the browser spec
 * holds the two equal): change both together.
 */
export function sameValues(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, at) => keyOf(value) === keyOf(b[at]))
}

/**
 * What is wrong with option values the website would read as one another, or null. The website's pages find a
 * photo for a finish or a size by looking for the value in the photo's text, so no value of a product may be
 * part of another value of the same product (`Oak` in `Dark Oak`, `Large` in `Extra Large`), whichever option it
 * is in. Compared trimmed and without case, as text; a value equal to another is the same value, not a clash.
 * `existing` is every value the product already has. Only a clash that involves one of `incoming` is reported:
 * a product already in this state is never made to fix it by saving something else. `had` is the values the
 * variant being saved held before: keeping one of them is not new either, so a price edit on a clashing product saves.
 */
export function containedValuesProblem(existing: readonly string[], incoming: readonly string[], had: readonly string[] = []): string | null {
  const known = new Map<string, string>()
  for (const value of [...existing, ...incoming]) if (!known.has(keyOf(value))) known.set(keyOf(value), value.trim())
  // a value the product already has is not new, whatever it clashes with
  const alreadyThere = new Set([...existing, ...had].map(keyOf))
  const fresh = new Set(incoming.map(keyOf).filter((key) => !alreadyThere.has(key)))
  for (const [a, shownA] of known) {
    for (const [b, shownB] of known) {
      if (a === b || a === '' || b === '' || !a.includes(b)) continue
      if (!fresh.has(a) && !fresh.has(b)) continue
      return `"${shownB}" is part of "${shownA}". Use names that are not part of each other.`
    }
  }
  return null
}

/**
 * The option values a photo's alt text names that the photo is not marked as showing. The website reads the alt
 * text to pick a photo for a finish, size or colour, so an alt that says `Oak` on a photo that shows Birch would
 * put it with the wrong option. Compared as text, without case. `all` is every value the product has; `shows`
 * is the photo's own `optionValues`. A warning for the editor, never a refusal.
 */
export function altNamesOtherValues(alt: string, shows: readonly string[], all: readonly string[]): string[] {
  const text = foldCase(alt)
  const own = new Set(shows.map(keyOf))
  const named: string[] = []
  for (const value of all) {
    const key = keyOf(value)
    if (key === '' || own.has(key) || !text.includes(key) || named.some((n) => keyOf(n) === key)) continue
    named.push(value.trim())
  }
  return named
}

/** What is wrong with a product's option names, or null: two at most, none blank, no two alike without case. */
export function optionNamesProblem(names: readonly string[]): string | null {
  if (names.length > MAX_OPTIONS) return 'Two options at most.'
  if (names.some((name) => name.trim() === '')) return 'Give each option a name.'
  if (names.some((name) => name.length > OPTION_TEXT_MAX)) return `Keep each name under ${OPTION_TEXT_MAX} characters.`
  if (new Set(names.map(keyOf)).size < names.length) return 'Two options cannot share a name.'
  return null
}

/** What is wrong with a variant's values for these option names, or null: one value for each name, none blank. */
export function valuesProblem(names: readonly string[], values: readonly string[]): string | null {
  if (values.length !== names.length) return 'Give it one value for each option.'
  if (values.some((value) => value.trim() === '')) return 'Give each option a value.'
  if (values.some((value) => value.length > OPTION_TEXT_MAX)) return `Keep each value under ${OPTION_TEXT_MAX} characters.`
  return null
}

/**
 * What saving these option names over the stored ones does to the variants. The same count is renames: no
 * value changes. One more is a name added at the end: every variant gets a value for it. One fewer is the place
 * whose name is gone, the others exactly as they were: every variant loses that value. A stored name moved to
 * another place is refused (the values would stay put under the other name), and so is anything else.
 */
export type OptionChange = { kind: 'rename' } | { kind: 'add' } | { kind: 'remove'; at: number } | { kind: 'refused'; message: string }
export function optionChange(stored: readonly string[], names: readonly string[]): OptionChange {
  // A stored name at another place would leave each variant's values where they were, now read under the other
  // name: reordering by the back door. A removal never does it (the names left are the stored ones, exactly)
  if (names.length >= stored.length && names.some((name, at) => stored.some((was, i) => i !== at && keyOf(was) === keyOf(name)))) {
    return { kind: 'refused', message: 'Options cannot swap places. Rename them one at a time.' }
  }
  if (names.length === stored.length) return { kind: 'rename' }
  if (names.length === stored.length + 1) return { kind: 'add' }
  if (names.length > stored.length) return { kind: 'refused', message: 'Add one option at a time.' }
  if (names.length < stored.length - 1) return { kind: 'refused', message: 'Remove one option at a time.' }
  for (let at = 0; at < stored.length; at++) {
    const kept = stored.filter((_, i) => i !== at)
    if (kept.every((name, i) => name === names[i])) return { kind: 'remove', at }
  }
  return { kind: 'refused', message: 'Remove an option on its own, then rename.' }
}

/** A variant's shipping weight as a row shows it: `12 lb`, or nothing. */
export function weightText(lb: number | null): string {
  return lb === null ? '' : `${lb} lb`
}

// Photos. The browser uploads a file straight to the photo store (blob.ts has the server's side), so these are
// shared: the browser checks a file before sending it, the store's token holds it to the same.

/** What the photo store takes: JPEG, PNG and WebP. */
export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const

/** The largest file the photo store takes: 25 MB, a camera's photo with room to spare. */
export const MAX_PHOTO_BYTES = 25 * 1024 * 1024

/** The longest side a photo's width or height may have, in pixels. */
export const PHOTO_SIDE_MAX = 20_000

/** The longest a photo's file name may be in the store, before the store's random suffix. */
const PHOTO_NAME_MAX = 100

// An extension: a dot and a few letters or digits at the end
const EXTENSION = /\.[a-z0-9]{1,10}$/

/**
 * Where a product's photo goes in the store: `catalog/<product id>/<the file's name, made safe>`. Made safe: lower
 * case, letters, digits, dot, hyphen and underscore only (anything else a hyphen), no leading dot, at most 100
 * characters with the extension kept, `photo` when nothing is left. The store adds a random suffix. Making a
 * safe name safe again changes nothing, so the token route recomputes it to compare.
 */
export function uploadPath(productId: string, fileName: string): string {
  return `catalog/${productId}/${safePhotoName(fileName)}`
}

/** A file's name made safe for the store, as `uploadPath` says (the Shopify import's pathnames use it too). */
export function safePhotoName(fileName: string): string {
  const name = fileName.toLowerCase().replace(/[^a-z0-9._-]/g, '-').replace(/^\.+/, '')
  const extension = EXTENSION.exec(name)?.[0] ?? ''
  const cut = name.length > PHOTO_NAME_MAX ? name.slice(0, PHOTO_NAME_MAX - extension.length) + extension : name
  return cut === '' ? 'photo' : cut
}
