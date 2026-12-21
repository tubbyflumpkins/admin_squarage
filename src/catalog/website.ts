// What the public website does with a product, said once for admin's product page: which of its three product
// pages draws it, its address there, whether its photos are one slideshow or one for each colour, and where each
// piece of text admin holds appears. Copied from the website's own code (~/code/squarage: app/products/[handle]/
// page.tsx, lib/mateoProducts.ts, components/ProductPage.tsx, WarpedProductPage.tsx, MateoProductPage.tsx,
// ProductDetailsAccordion.tsx). The website decides; this file only repeats it, so the two change together (the
// products skill, "The website's rules, repeated here"). Pure and client-safe.

/** The live website. Every address admin shows of it is built on this. */
export const WEBSITE_ORIGIN = 'https://www.squarage.com'

/**
 * Which of the website's product pages draws a product: the Mateo chair's one page for its three styles, the
 * Warped page (a slideshow for each wood finish), or the page every other product gets (one photo a colour).
 */
export type WebsitePage = 'chair' | 'shelf' | 'table'

/** The three chair products share one page: each handle is a style of it (the website's MATEO_PRODUCT_HANDLES). */
const CHAIR_STYLES: Readonly<Record<string, string>> = { 'mateo-pose': 'pose', 'mateo-tabouret': 'tabouret', 'mateo-diner': 'dine' }
/** The one page the chairs share (the website's MATEO_UNIFIED_HANDLE). */
const CHAIR_PAGE_HANDLE = 'mateo-chair'
/** The collection whose products get the Warped page (the website's own test: the product is in `warped`). */
const SHELF_COLLECTION = 'warped'

/** The page the website draws a product with: by its handle for the chairs, by its collection for the shelves, else the page every other product gets. */
export function websitePage(product: { handle: string; collectionHandle: string | null }): WebsitePage {
  if (Object.hasOwn(CHAIR_STYLES, product.handle)) return 'chair'
  return product.collectionHandle === SHELF_COLLECTION ? 'shelf' : 'table'
}

/**
 * A product's page on the live website: `/products/<handle>`, or for a chair the one page the three share,
 * opened on its style (`/products/mateo-chair?style=tabouret`), as the website itself redirects.
 */
export function websiteAddress(handle: string): string {
  const style = Object.hasOwn(CHAIR_STYLES, handle) ? CHAIR_STYLES[handle] : null
  return style === null ? `${WEBSITE_ORIGIN}/products/${encodeURIComponent(handle)}` : `${WEBSITE_ORIGIN}/products/${CHAIR_PAGE_HANDLE}?style=${style}`
}

/** The same address without the site: what the Details card shows as the product's address (a chair's is the shared page opened on its style, not its own handle). */
export function websitePath(handle: string): string {
  return websiteAddress(handle).slice(WEBSITE_ORIGIN.length)
}

/**
 * Whether the website shows a different slideshow for each colour. Only the Warped page does: picking a finish
 * (and a size) shows that one's photos in order, then the photos that belong to every option. The other two
 * pages show one photo for the colour picked.
 */
export function slideshowPerColour(page: WebsitePage): boolean {
  return page === 'shelf'
}

/** The fields of a product whose words the website shows or reads. */
export type WebsiteField = 'title' | 'description' | 'sizeText' | 'productType' | 'tags' | 'collection' | 'alt' | 'optionValues'

const SEARCH_ONLY = "Not shown. The search on the website's Products page reads it."
const COLLECTION = "Sets which collection page lists it and which kind of page draws it. The website words the collection's name itself."

/** Where each field appears on the website, for the page that draws the product. Short lines, shown beside the field. */
export const WHERE_SHOWN: Readonly<Record<WebsitePage, Readonly<Record<WebsiteField, string>>>> = {
  table: {
    title: "The page's title. Also on the Products page, in the cart and in search results.",
    description: 'Under the price. Also what search results say about the page.',
    sizeText: 'In the Dimensions section. Left empty, the page says Custom sizing available.',
    productType: SEARCH_ONLY,
    tags: SEARCH_ONLY,
    collection: COLLECTION,
    alt: 'Read out for the photo, and shown if it cannot load.',
    optionValues: "The name on each colour's button.",
  },
  shelf: {
    title: "The page's title. Also on the Products page, in the cart and in search results.",
    description: 'Under the price. Also what search results say about the page.',
    sizeText: 'In the Dimensions section. Left empty, the page says Custom sizing available.',
    productType: SEARCH_ONLY,
    tags: SEARCH_ONLY,
    collection: COLLECTION,
    alt: 'Read out for the photo, and shown if it cannot load.',
    optionValues: "The name on each finish's button. The website knows Birch, Oak and Walnut.",
  },
  chair: {
    title: "In the cart and the bar that follows the page. The page's own title is Mateo Chair, which the website holds.",
    description: 'Under the price, while this style is picked.',
    sizeText: 'In the Dimensions section, while this style is picked.',
    productType: SEARCH_ONLY,
    tags: SEARCH_ONLY,
    collection: COLLECTION,
    alt: 'Read out for the photo in the cart.',
    optionValues: "Matched to the website's own nine colours by name. The website shows its own spelling.",
  },
}

/** What the website's page shows that admin does not hold: it is written in the website's own code. One line a page. */
export const HELD_BY_WEBSITE: Readonly<Record<WebsitePage, string>> = {
  table:
    'The website keeps the rest itself, the same for every Tiled piece: the Details, Responsible Design and Care sections, the questions, the shipping note and the badges.',
  shelf:
    'The website keeps the rest itself, the same for every Warped piece: the Details, Responsible Design and Care sections, the questions, the shipping note, the badges and the link to the shelf designer.',
  chair:
    'The website keeps the rest itself: the title Mateo Chair, the three style names, the nine colours, the gallery photos, the dimensions drawings, the Details, Responsible Design and Care sections, the questions and the badges.',
}

/**
 * What the website does with the photo chosen for a colour, for the page that draws the product. Where a colour has
 * one photo (a table, a chair) the choice is a tie, not a move of the photos' order, and has no Undo: the words say
 * so and how to go back. A shelf's choice is a move, and the card offers Undo after it.
 */
export const COLOUR_PHOTO_USE: Readonly<Record<WebsitePage, string>> = {
  table: 'The page switches to this photo when the colour is picked. The cart shows it too. A photo taken from another colour leaves that colour with none. There is no Undo here. To go back, choose the old photo again for each colour that changed.',
  shelf: "It becomes the first photo of this one's slideshow. The cart shows it too.",
  chair: "The chair's page draws the chair itself. This photo is for the cart. A photo taken from another colour leaves that colour with none. There is no Undo here. To go back, choose the old photo again for each colour that changed.",
}

/**
 * What the On the website switch does, as of 2026-12-17: the switch decides what is in the feed the website will
 * read (src/store/read.ts) and what its checkout will sell, but the live website still reads Shopify, so nothing a
 * customer sees changes yet. Reword this the day the website reads admin.
 */
export const ON_WEBSITE_EXPLAINED =
  'On the website: the product is in the list the website reads, with its photos and prices, and can be bought there. Off, it is left out. The live website still reads Shopify until it moves to admin, so today customers see no change.'

/** What choosing a labs design does: nothing but the Design card reads it (not the feed, not orders, not labs). */
export const LABS_DESIGN_EXPLAINED =
  'This ties the product to the labs design it is made from. Its drawing shows here. Open labs opens labs, where the design can be picked. It changes nothing on the website.'
