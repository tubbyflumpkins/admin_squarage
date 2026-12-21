import type { WebsitePage } from './website'

// The one table of colour name to colour value, copied from the website's own (~/code/squarage): the chair's
// finishes from lib/poseColors.ts (POSE_FINISHES), the tiled pieces' from components/ProductPage.tsx
// (getSwatchColor), and the three wood finishes, which have no flat colour, as the small pictures the Warped
// page shows (public/textures/swatches/<name>.webp, copied to this repo's public/swatches/). The website
// decides; when it changes a colour or adds one, change it here too (the products skill). Yellow and Orange
// are different colours on a chair and on a tiled piece, so the table is kept by the page that draws the product.
// Pure and client-safe.

/** What to draw for a colour: a flat colour, or a small picture on this site (a wood finish). */
export type SwatchLook = { colour: string } | { image: string }

const CHAIR: Readonly<Record<string, string>> = {
  squarage: '#4A9B4E',
  rose: '#E0908A',
  sky: '#7EB5D5',
  mint: '#8FB89A',
  yellow: '#F0DC73',
  midnight: '#2B4570',
  orange: '#E2692E',
  merlot: '#7B3542',
  cream: '#F4E8D0',
}

const TABLE: Readonly<Record<string, string>> = {
  black: '#000000',
  blue: '#01BAD5',
  green: '#4A9B4E',
  orange: '#F7901E',
  red: '#F04E23',
  white: '#FFFFFF',
  yellow: '#F5B74C',
  pink: '#F2BAC9',
  'dark blue': '#2274A5',
}

const SHELF: Readonly<Record<string, string>> = {
  birch: '/swatches/birch.webp',
  oak: '/swatches/oak.webp',
  walnut: '/swatches/walnut.webp',
}

/** A colour's name as two are compared: without accents, case or space at either end (the website's own rule, so `Rose` finds `Rosé`). */
export function colourKey(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase()
}

/** Whether an option holds colours or finishes, by its name: Color, Colour or Finish (the names the website's pages look for). */
export function isColourOption(name: string): boolean {
  return ['color', 'colour', 'finish'].includes(name.trim().toLowerCase())
}

/** The colour on file for a name on that page of the website, or null: no colour on file. */
export function colourOf(page: WebsitePage, name: string): SwatchLook | null {
  const key = colourKey(name)
  if (page === 'shelf') return Object.hasOwn(SHELF, key) ? { image: SHELF[key] } : null
  const table = page === 'chair' ? CHAIR : TABLE
  return Object.hasOwn(table, key) ? { colour: table[key] } : null
}

/**
 * The swatch for a variant: the colour of its value under the product's colour option (the first option named
 * Color, Colour or Finish). `undefined` when the product has no such option, so nothing is drawn; `null` when it
 * has one and the name has no colour on file, so the pale ring is.
 */
export function swatchOf(page: WebsitePage, optionNames: readonly string[], optionValues: readonly string[]): SwatchLook | null | undefined {
  const at = optionNames.findIndex(isColourOption)
  if (at === -1 || optionValues[at] === undefined) return undefined
  return colourOf(page, optionValues[at])
}

/** What a product's photos belong to when they belong to all: `Every colour` when its one option is a colour, else `Every option`. */
export function everyLabel(optionNames: readonly string[]): string {
  return optionNames.length === 1 && isColourOption(optionNames[0]) ? 'Every colour' : 'Every option'
}
