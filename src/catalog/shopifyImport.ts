/**
 * The one-time Shopify import's mapping (pure): what the Storefront API answers for a product, and what of it
 * goes into the catalog's tables. `scripts/importShopify.ts` reads Shopify, copies the photos and writes the
 * rows; this file only decides. Values are kept exactly as Shopify has them (`Rose` stays `Rose`).
 *
 * Relative imports only: the script and the browser spec load it.
 */
import {
  COLLECTION_TEXT_MAX,
  HANDLE_MAX,
  MAX_OPTIONS,
  TAGS_MAX,
  TAG_MAX,
  TITLE_MAX,
  handleProblemWithin,
  optionNamesProblem,
  safePhotoName,
  sameValues,
  valuesProblem,
  variantTitle,
} from './rules'

/** A refusal of the import's own, naming what in Shopify's answer it cannot take. Nothing is written. */
export class ImportProblem extends Error {}

export type ShopifyImage = {
  id: string
  /** The address as Shopify lists it: its last part is the file name. */
  url: string
  /** The address the API gives when asked for PNG (`url(transform: { preferredContentType: PNG })`). */
  pngUrl: string
  /** The same, asked for JPG. */
  jpgUrl: string
  altText: string | null
  /** Nullable in the API's types: a photo without whole, positive sides is refused. */
  width: number | null
  height: number | null
}

export type ShopifyVariant = {
  id: string
  selectedOptions: { name: string; value: string }[]
  price: { amount: string }
  availableForSale: boolean
  weight: number | null
  weightUnit: string
  image: { id: string } | null
}

export type ShopifyProduct = {
  id: string
  handle: string
  title: string
  /** Plain text, as the API's `description` gives it. */
  description: string
  productType: string
  tags: string[]
  options: { name: string; values: string[] }[]
  /** The metafields `custom.size` and `custom.multisize`, their values or null. */
  size: string | null
  multisize: string | null
  variants: ShopifyVariant[]
  images: ShopifyImage[]
}

export type ShopifyCollection = { handle: string; title: string }

export type PhotoFormat = 'PNG' | 'JPG'

/** One photo to copy: where to fetch it, where it goes in the store, and its row's fields but the stored file's. */
export type NewImportPhoto = {
  shopifyId: string
  position: number
  fileName: string
  format: PhotoFormat
  /** The address its bytes are fetched from, in the format its name says. */
  source: string
  /** Where a preview (`--link`) points its row instead: the CDN's own address, light (`linkAddress`). */
  link: string
  pathname: string
  alt: string
  width: number
  height: number
  isDimensions: boolean
  /** The Shopify id of the variant it is tied to, or null for every option. */
  variantShopifyId: string | null
}

export type NewImportVariant = {
  shopifyId: string
  position: number
  optionValues: string[]
  priceCents: number
  weightLb: number | null
  forSale: boolean
}

export type NewCatalogProduct = {
  collection: ShopifyCollection | null
  product: {
    shopifyId: string
    handle: string
    title: string
    description: string
    sizeText: string
    productType: string
    tags: string[]
    optionNames: string[]
    onWebsite: true
    designId: null
  }
  variants: NewImportVariant[]
  photos: NewImportPhoto[]
  /** What the run should say about this product: a weight rounded, two dimensions drawings. */
  notes: string[]
}

const PRICE = /^(\d+)(?:\.(\d{1,2}))?$/
const MAX_CENTS = 999_999_999

/** Whole cents from Shopify's decimal string ("450.0"), digit by digit, never through a float. Throws for anything else. */
export function centsOf(amount: string): number {
  const match = PRICE.exec(amount)
  if (!match) throw new ImportProblem(`the price "${amount}" is not a plain amount`)
  const [, dollars, fraction = ''] = match
  // Over nine digits of dollars is past any price: refused before the number could lose a digit
  const cents = dollars.replace(/^0+(?=\d)/, '').length > 7 ? Infinity : Number(dollars) * 100 + Number(fraction.padEnd(2, '0'))
  if (cents > MAX_CENTS) throw new ImportProblem(`the price "${amount}" is more than a price can be`)
  return cents
}

/** The file's own name: the address's last part, without its query, decoded, in NFC (as every string the import takes). */
export function fileNameOf(url: string): string {
  const last = url.split('?')[0].split('#')[0].split('/').pop() ?? ''
  try {
    return decodeURIComponent(last).normalize('NFC')
  } catch {
    return last.normalize('NFC')
  }
}

/** The format the file's name says: PNG for `.png`, JPG for `.jpg` or `.jpeg`. Anything else is refused. */
export function photoFormat(fileName: string): PhotoFormat {
  const extension = /\.([a-z0-9]+)$/i.exec(fileName)?.[1].toLowerCase()
  if (extension === 'png') return 'PNG'
  if (extension === 'jpg' || extension === 'jpeg') return 'JPG'
  throw new ImportProblem(`the photo ${fileName} is neither .png nor .jpg`)
}

/**
 * The one host the import fetches photos from: Shopify's shared CDN, the same for every store (it is not the
 * store's domain). Every photo the Storefront API lists for the studio is on it (checked 2026-12-13).
 */
export const SHOPIFY_PHOTO_HOST = 'cdn.shopify.com'

/** The content type a format's bytes must come back as. */
export const CONTENT_TYPE: Record<PhotoFormat, string> = { PNG: 'image/png', JPG: 'image/jpeg' }

/**
 * Where a photo's bytes are fetched from: the address the API gave for that format, with the CDN's own `format`
 * set. Asked for the format a file already has, the API hands back the address unchanged, and the CDN serves
 * that as JPEG whatever the name says (read on 2026-12-13): the parameter is what gets the PNG. Only an https
 * address on `host` (SHOPIFY_PHOTO_HOST in a run, no port, no user) is taken; anything else is refused.
 */
export function photoAddress(apiUrl: string, format: PhotoFormat, host: string): string {
  let url: URL
  try {
    url = new URL(apiUrl)
  } catch {
    throw new ImportProblem("is not at an https address on the photos' host")
  }
  if (!onPhotoHost(url, host)) throw new ImportProblem("is not at an https address on the photos' host")
  url.searchParams.set('format', format === 'PNG' ? 'png' : 'jpg')
  return url.toString()
}

/** The width a linked photo is asked for: light enough for the Products page, sharp enough to judge. */
export const LINK_WIDTH = 1600

/**
 * A preview's photo address (`--link`): the image's own CDN address with `width=1600` and no `format`, so the CDN
 * serves a light file; its `v=` and anything else kept. Only an https address on `host` is taken, as for a copy.
 */
export function linkAddress(imageUrl: string, host: string): string {
  let url: URL
  try {
    url = new URL(imageUrl)
  } catch {
    throw new ImportProblem("is not at an https address on the photos' host")
  }
  if (!onPhotoHost(url, host)) throw new ImportProblem("is not at an https address on the photos' host")
  url.searchParams.delete('format')
  url.searchParams.set('width', String(LINK_WIDTH))
  return url.toString()
}

/** An https address on exactly that host, with no port and no user: the only kind the import fetches. */
export function onPhotoHost(url: URL, host: string): boolean {
  return url.protocol === 'https:' && url.hostname === host && url.port === '' && url.username === '' && url.password === ''
}

/** A file whose name has the word `dimensions`, without case: the product's dimensions drawing. */
export function isDimensionsName(fileName: string): boolean {
  return /dimensions/i.test(fileName)
}

/**
 * `catalog/shopify/<handle>/<the image's numeric id>-<file name made safe>` (`safePhotoName`: never a second
 * segment, nothing the store would echo back otherwise): fixed, so a second run writes the same file.
 */
export function importPath(handle: string, imageId: string, fileName: string): string {
  return `catalog/shopify/${handle}/${imageId.split('/').pop()}-${safePhotoName(fileName.split('?')[0])}`
}

/** Lower case, accents dropped, and nothing but letters and digits: `Corner_Full-Walnut 03` is `cornerfullwalnut03`. */
function folded(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * The variant a photo belongs to, by its Shopify id, or null for every option. Shopify's own tie when exactly
 * one variant points at the photo; otherwise the one variant whose option values all appear in the file's name
 * (the name without its extension, compared folded: `shoerack_oakmedium.png` is Oak and Medium); when two or
 * more match, or none, null. A variant with no values matches no name.
 */
export function variantOfPhoto(photo: Pick<ShopifyImage, 'id' | 'url'>, variants: readonly ShopifyVariant[]): string | null {
  const pointing = variants.filter((v) => v.image?.id === photo.id)
  if (pointing.length === 1) return pointing[0].id
  const name = folded(fileNameOf(photo.url).replace(/\.[^.]*$/, ''))
  const named = variants.filter((v) => {
    const values = v.selectedOptions.map((o) => folded(o.value))
    return values.length > 0 && values.every((value) => value !== '' && name.includes(value))
  })
  return named.length === 1 ? named[0].id : null
}

const POUNDS_PER: Record<string, number> = { POUNDS: 1, OUNCES: 1 / 16, KILOGRAMS: 1 / 0.45359237, GRAMS: 1 / 453.59237 }

/** A weight in whole pounds, rounded to nearest; `rounded` when it was not whole pounds already. */
export function poundsOf(weight: number | null, unit: string): { lb: number | null; rounded: boolean } {
  if (weight === null) return { lb: null, rounded: false }
  const per = POUNDS_PER[unit]
  if (per === undefined) throw new ImportProblem(`the weight unit ${unit} is not known`)
  const exact = weight * per
  const lb = Math.round(exact)
  return { lb, rounded: Math.abs(exact - lb) > 1e-9 }
}

/** Shopify's way of saying a product has no options: one option, `Title`, whose one value is `Default Title`. */
function hasNoOptions(options: ShopifyProduct['options']): boolean {
  return options.length === 0 || (options.length === 1 && options[0].name === 'Title' && options[0].values.length === 1 && options[0].values[0] === 'Default Title')
}

/** Every string in Shopify's answer in Unicode NFC, so a value that looks the same is the same string as one typed here. */
function nfc<T>(value: T): T {
  if (typeof value === 'string') return value.normalize('NFC') as T
  if (Array.isArray(value)) return value.map(nfc) as T
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, nfc(inner)])) as T
  return value
}

/** A photo's side as the catalog takes it: a whole number of pixels, above zero. */
const wholeSide = (side: number | null): side is number => side !== null && Number.isInteger(side) && side > 0

/** A rule's refusal as the run words it: the field ("the handle is"), then the rule's own words. */
function refused(field: string, problem: string | null): void {
  if (problem !== null) throw new ImportProblem(`${field} refused: ${problem.replace(/\.$/, '')}`)
}

/** A collection's handle and title as the Collections dialog takes them. */
function checkCollection(collection: ShopifyCollection): void {
  refused("the collection's handle is", handleProblemWithin(collection.handle, COLLECTION_TEXT_MAX))
  if (collection.title.trim() === '') throw new ImportProblem("the collection's title is blank")
  if (collection.title.length > COLLECTION_TEXT_MAX) throw new ImportProblem(`the collection's title is over ${COLLECTION_TEXT_MAX} characters`)
}

/**
 * A collection as the catalog will hold it (the row the import adds): in NFC, its handle and title as the
 * Collections dialog takes them. Throws an ImportProblem naming the collection's handle and the field.
 */
export function mapShopifyCollection(collection: ShopifyCollection): ShopifyCollection {
  const taken = nfc({ handle: collection.handle, title: collection.title })
  try {
    checkCollection(taken)
  } catch (error) {
    if (error instanceof ImportProblem) throw new ImportProblem(`${collection.handle}: ${error.message}`)
    throw error
  }
  return taken
}

/**
 * What the catalog's own actions would refuse, before anything is fetched: the handle and title as the Details
 * dialog takes them, the collection's as the Collections dialog does, the option names and each variant's
 * values by `optionNamesProblem` and `valuesProblem`, no two variants alike by `sameValues`, the tags. A row the
 * import wrote past these would come in, and then the dialogs would refuse to save it until someone changed
 * what they did not touch (or the insert would fail after every photo was copied).
 */
function checkRules(product: ShopifyProduct, collection: ShopifyCollection | null, optionNames: readonly string[], values: readonly string[][]): void {
  refused('the handle is', handleProblemWithin(product.handle, HANDLE_MAX))
  if (product.title.trim() === '') throw new ImportProblem('the title is blank')
  if (product.title.length > TITLE_MAX) throw new ImportProblem(`the title is over ${TITLE_MAX} characters`)
  if (collection) checkCollection(collection)
  refused('the option names are', optionNamesProblem(optionNames))
  for (const these of values) refused("a variant's values are", valuesProblem(optionNames, these))
  for (const [at, these] of values.entries()) {
    if (values.slice(at + 1).some((other) => sameValues(these, other))) throw new ImportProblem(`two variants have the same values (${variantTitle(these)})`)
  }
  if (product.tags.length > TAGS_MAX) throw new ImportProblem(`${product.tags.length} tags, the catalog holds at most ${TAGS_MAX}`)
  if (product.tags.some((tag) => tag.length > TAG_MAX)) throw new ImportProblem(`a tag is over ${TAG_MAX} characters`)
}

/**
 * A product as the catalog will hold it: its fields, its variants in Shopify's order, and its photos in Shopify's
 * order with where each is fetched from, where it goes in the store and which variant it belongs to. On the
 * website, no labs design. Every string is taken in NFC first, before any rule or tie. Every photo's address
 * must be https on `photoHost`. Throws an ImportProblem, naming the product's handle and the field, for anything
 * it cannot take, the catalog's own rules included (`checkRules`).
 */
export function mapShopifyProduct(product: ShopifyProduct, collection: ShopifyCollection | null, photoHost: string): NewCatalogProduct {
  try {
    return mapProduct(nfc(product), nfc(collection), photoHost)
  } catch (error) {
    if (error instanceof ImportProblem) throw new ImportProblem(`${product.handle}: ${error.message}`)
    throw error
  }
}

function mapProduct(product: ShopifyProduct, collection: ShopifyCollection | null, photoHost: string): NewCatalogProduct {
  const notes: string[] = []
  const noOptions = hasNoOptions(product.options)
  const optionNames = noOptions ? [] : product.options.map((o) => o.name)
  if (optionNames.length > MAX_OPTIONS) throw new ImportProblem(`${optionNames.length} options, the catalog holds at most ${MAX_OPTIONS}`)
  if (product.variants.length === 0) throw new ImportProblem('no variant')

  const variants = product.variants.map((v, position): NewImportVariant => {
    // The values in the places of the option names, whatever order Shopify lists them in
    const optionValues = optionNames.map((name) => {
      const value = v.selectedOptions.find((o) => o.name === name)?.value
      if (value === undefined) throw new ImportProblem(`a variant has no value for ${name}`)
      return value
    })
    const { lb, rounded } = poundsOf(v.weight, v.weightUnit)
    if (rounded) notes.push(`weight of ${optionValues.join(' / ') || 'its variant'} rounded to ${lb} lb (${v.weight} ${v.weightUnit})`)
    return { shopifyId: v.id, position, optionValues, priceCents: centsOf(v.price.amount), weightLb: lb, forSale: v.availableForSale }
  })
  checkRules(product, collection, optionNames, variants.map((v) => v.optionValues))

  // At most one drawing: the last whose name says dimensions
  const drawings = product.images.filter((image) => isDimensionsName(fileNameOf(image.url)))
  const drawing = drawings.at(-1) ?? null
  if (drawings.length > 1) {
    const others = drawings.slice(0, -1).map((image) => fileNameOf(image.url)).join(', ')
    notes.push(`two or more dimensions drawings: ${fileNameOf(drawing!.url)} is the drawing, ${others} ${drawings.length > 2 ? 'are' : 'is'} not`)
  }

  const photos = product.images.map((image, position): NewImportPhoto => {
    const fileName = fileNameOf(image.url)
    const format = photoFormat(fileName)
    const isDimensions = image === drawing
    const { width, height } = image
    if (!wholeSide(width) || !wholeSide(height)) throw new ImportProblem(`the photo ${fileName} has no whole, positive width and height`)
    let source: string
    let link: string
    try {
      // The listed address too: it names the file the run says it copies, and a preview links it
      link = linkAddress(image.url, photoHost)
      source = photoAddress(format === 'PNG' ? image.pngUrl : image.jpgUrl, format, photoHost)
    } catch (error) {
      if (error instanceof ImportProblem) throw new ImportProblem(`the photo ${fileName} ${error.message}`)
      throw error
    }
    return {
      shopifyId: image.id,
      position,
      fileName,
      format,
      source,
      link,
      pathname: importPath(product.handle, image.id, fileName),
      alt: image.altText ?? '',
      width,
      height,
      isDimensions,
      // A product with no options has nothing to tie a photo to: every photo is for its one variant
      variantShopifyId: isDimensions || noOptions ? null : variantOfPhoto(image, product.variants),
    }
  })

  const sizeText = [product.size, product.multisize].filter((text): text is string => text !== null && text !== '').join('\n')
  return {
    collection,
    product: {
      shopifyId: product.id,
      handle: product.handle,
      title: product.title,
      description: product.description,
      sizeText,
      productType: product.productType,
      tags: [...product.tags],
      optionNames,
      onWebsite: true,
      designId: null,
    },
    variants,
    photos,
    notes,
  }
}
