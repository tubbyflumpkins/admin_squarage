// Which of a product's option values a photo shows, worked out from what the website's pages already use: a
// Warped page reads the photo's text (its alt, else its file name) for a finish and a size, a Tiled page takes a
// colour's photo from the variant's own image and falls back to the text. The feed carries the answer as
// `optionValues`, and the site writes it into the text the pages search. Pure; the backfill script and the tests use it.

/** A value or a file name with everything but letters and digits removed, lower case: `Dark Oak` and `dark_oak` meet. */
export function squash(text: string): string {
  return text.normalize('NFKD').replace(/[^A-Za-z0-9]/g, '').toLowerCase()
}

/**
 * The part of an imported file name worth reading: the last segment of the pathname without Shopify's leading
 * image number, without a trailing generated id (`_63e2768a-4f5a-...`) and without the extension.
 */
export function readableFileName(pathname: string): string {
  const last = pathname.split('/').pop() ?? ''
  return last
    .replace(/^\d+-/, '')
    .replace(/_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?=\.|$)/i, '')
    .replace(/\.[A-Za-z0-9]{2,5}$/, '')
}

export type PhotoValuesInput = {
  pathname: string
  isDimensions: boolean
  /** The linked variant's option values, in the product's option order; null when the photo is tied to none. */
  variantValues: readonly string[] | null
  /** The product's options, in order: each one's values. Only these can be returned. */
  options: ReadonlyArray<readonly string[]>
}

/**
 * The option values the photo shows, one at most per option, in the product's option order.
 *
 * - The dimensions drawing shows none: the site finds it by the word `dimensions`.
 * - A photo tied to a variant shows that variant's values (the site's Tiled and Mateo pages pick a colour's photo
 *   by the variant's image, and a file name can name a second colour: `white_blackgrout`).
 * - For an option the variant does not decide (the photo is tied to no variant), the file name decides, as a
 *   Warped page reads it: the value the name contains, if exactly one of that option's values is in it.
 *   Two values in one name is a name that does not say, so that option gets none.
 * - Nothing matched gives [].
 */
export function photoOptionValues({ pathname, isDimensions, variantValues, options }: PhotoValuesInput): string[] {
  if (isDimensions) return []
  const name = squash(readableFileName(pathname))
  const found: string[] = []
  options.forEach((values, at) => {
    const own = variantValues?.[at]
    if (own !== undefined && values.includes(own)) {
      found.push(own)
      return
    }
    if (variantValues !== null && variantValues.length > 0) return
    const inName = values.filter((value) => squash(value) !== '' && name.includes(squash(value)))
    if (inName.length === 1) found.push(inName[0])
  })
  return found
}
