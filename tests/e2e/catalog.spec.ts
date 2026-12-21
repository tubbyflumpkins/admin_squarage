import { readFileSync } from 'node:fs'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import type { ProductPhoto } from '@/catalog/catalog'
import { placePhotoIn, type PhotoPlace } from '@/catalog/photoOrder'
import { lineTitle, sameValues } from '@/catalog/rules'
import { lockProductOfPhoto, placePhotoRow, sameValuesSql } from '@/catalog/statements'
import { lineTitleOf } from '@/orders/statements'
import { E2E_PHOTO_HOST } from '../../scripts/e2eEnv'
import { E2E_DESIGN, deleteCollectionsNamed, deleteE2EDesigns, deleteProductsNamed, e2eDatabase as database, insertE2EDesign } from './database'
import { callAction, letGoOfHeldRows, send, whileRowLocked } from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Every product this spec makes is titled "E2E catalog: …", and so is every collection, whose handle (made from
// its title) starts "e2e-catalog-". The UI makes them all; they are deleted after each test, pass or fail, products
// first (a collection still holding one cannot go), straight from the tests' own database.
// One more row, and the only one any test writes to labs' own table: the design tests invent ONE saved labs
// design in `labs_designs` on the tests' copy (insertE2EDesign: an id starting `design-e2e-catalog-`, a name
// starting "E2E catalog: ", a tiny SVG), deleted by that id prefix after each test and before the first.
const PREFIX = 'E2E catalog: '
const HANDLE_PREFIX = 'e2e-catalog-'
async function cleanUp() {
  // a held product row left by a test cut off by its time limit would make the delete wait
  await letGoOfHeldRows()
  await deleteProductsNamed(PREFIX)
  await deleteCollectionsNamed(PREFIX, HANDLE_PREFIX)
  await deleteE2EDesigns()
}

test.beforeAll(cleanUp)
test.afterEach(cleanUp)

/** The page's errors, collected while it runs, so a test can say there were none; each console error with where it came from. */
function errorsOf(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() !== 'error') return
    const { url, lineNumber, columnNumber } = message.location()
    errors.push(url ? `${message.text()} (at ${url}:${lineNumber}:${columnNumber})` : message.text())
  })
  page.on('pageerror', (error) => errors.push(error.message))
  return errors
}

/** This spec's tabs, in the order the page shows them. */
async function ourTabs(page: Page): Promise<string[]> {
  const tabs = await page.getByRole('navigation', { name: 'Collections' }).getByRole('link').allTextContents()
  return tabs.filter((tab) => tab.startsWith(PREFIX))
}

async function addCollection(page: Page, title: string) {
  const dialog = page.getByRole('dialog', { name: 'Collections' })
  await dialog.getByLabel('New collection').fill(title)
  await dialog.getByRole('button', { name: 'Add' }).click()
  await expect(dialog.getByLabel('New collection')).toHaveValue('')
  await expect(dialog.getByText(title, { exact: true })).toBeVisible()
}

/** Added with no labs design: the picker first (Next with none chosen), then the name and the collection. */
async function addProduct(page: Page, title: string, collection: string | null): Promise<string> {
  await page.getByRole('button', { name: 'Add product' }).click()
  const dialog = page.getByRole('dialog', { name: 'New product' })
  await dialog.getByRole('button', { name: 'Next' }).click()
  await expect(dialog.getByText('No labs design.')).toBeVisible()
  await dialog.getByLabel('Name').fill(title)
  // The tab's own collection, to start
  await expect(dialog.getByLabel('Collection').locator('option:checked')).toHaveText(collection ?? 'None')
  await dialog.getByRole('button', { name: 'Add' }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  await expect(page).toHaveURL(/\/products\/[0-9a-f-]{36}$/)
  return page.url().split('/').at(-1)!
}

test('an admin: collections, a product added, its details edited, switched on and off the website, found under its tab, deleted', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const lamps = `${PREFIX}Lamps`
  const mirrors = `${PREFIX}Mirrors`
  const title = `${PREFIX}Saturn lamp`
  const renamed = `${PREFIX}Saturn`

  // Two collections from the dialog, each placed last; Mirrors moved earlier
  await page.goto('/products')
  await expect(page.getByRole('heading', { level: 1, name: 'Products' })).toBeVisible()
  await page.getByRole('button', { name: 'Collections' }).click()
  await addCollection(page, lamps)
  await addCollection(page, mirrors)
  await expect.poll(() => ourTabs(page)).toEqual([lamps, mirrors])
  const collections = page.getByRole('dialog', { name: 'Collections' })
  await collections.getByRole('button', { name: `Collection actions: ${mirrors}` }).click()
  await expect(page.getByRole('menuitem', { name: 'Move later' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Move earlier' }).click()
  await expect.poll(() => ourTabs(page)).toEqual([mirrors, lamps])
  expect(await database()`select handle from catalog_collections where title = ${lamps}`).toEqual([{ handle: 'e2e-catalog-lamps' }])
  await collections.getByRole('button', { name: 'Done' }).click()
  await expect(collections).toBeHidden()

  // Its tab, in the address; empty so far. An unknown handle is All
  await page.getByRole('navigation', { name: 'Collections' }).getByRole('link', { name: lamps }).click()
  await expect(page).toHaveURL(`${baseURL}/products?collection=e2e-catalog-lamps`)
  await expect(page.getByText('Nothing in this collection yet.')).toBeVisible()

  // Added from the tab: its collection to start, then on to its page with one variant at $0, off the website
  const id = await addProduct(page, title, lamps)
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1)
  const details = page.locator('section').filter({ has: page.getByRole('heading', { level: 3, name: 'Details' }) })
  await expect(details).toContainText('/products/e2e-catalog-saturn-lamp')
  await expect(details).toContainText(lamps)
  const onWebsite = page.getByRole('switch', { name: 'On the website' })
  await expect(onWebsite).toHaveAttribute('aria-checked', 'false')
  // Off the website there is no page to view. What the switch does is said under the title (true before and after the website reads admin), what a labs design does under the design
  const viewOnWebsite = page.getByRole('link', { name: /^View on the website/ })
  await expect(viewOnWebsite).toHaveCount(0)
  await expect(page.getByText("On the website means squarage.com may show this product. The website shows admin's products once it reads them from admin.", { exact: true })).toBeVisible()
  await expect(page.locator('section').filter({ has: page.getByRole('heading', { level: 3, name: 'Design' }) }).getByText(/It changes nothing on the website\.$/)).toBeVisible()
  // Every text the website shows is in Details, each with where it appears; and what the website keeps itself
  await expect(details.getByText("The page's title. Also on the Products page, in the cart and in search results.")).toBeVisible()
  await expect(details.getByText('In the Dimensions section. Left empty, the page says Custom sizing available.')).toBeVisible()
  await expect(details.getByText(/^The website keeps the rest itself/)).toBeVisible()
  await expect(details.getByRole('link')).toHaveCount(0)
  expect(await database()`select handle, on_website from catalog_products where id = ${id}`).toEqual([{ handle: 'e2e-catalog-saturn-lamp', on_website: false }])
  expect(await database()`select price_cents, option_values from catalog_variants where product_id = ${id}`).toEqual([{ price_cents: 0, option_values: [] }])

  // The details: a handle that is not one is marked; the address line follows what is typed; tags kept clean
  await details.getByRole('button', { name: 'Edit' }).click()
  const edit = page.getByRole('dialog', { name: 'Details' })
  await edit.getByLabel('Name').fill(renamed)
  await edit.getByLabel('Address on the website').fill('The-Saturn')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit.getByText('Use lower-case letters and numbers, with single hyphens between words.')).toBeVisible()
  await edit.getByLabel('Address on the website').fill('e2e-catalog-saturn')
  await expect(edit.getByText('/products/e2e-catalog-saturn', { exact: true })).toBeVisible()
  await expect(edit.getByText('Under the price. Also what search results say about the page.')).toBeVisible()
  await edit.getByLabel('Type').fill('Lamp')
  await edit.getByLabel('Size').fill('12 x 12 x 18 in')
  await edit.getByLabel('Description').fill('A ring around a glowing ball.')
  await edit.getByLabel('Tags').fill(' glow, lamp,, glow ')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit).toBeHidden()
  await expect(page.getByRole('heading', { level: 1, name: renamed })).toBeVisible()
  await expect(details).toContainText('/products/e2e-catalog-saturn')
  await expect(details).toContainText('glow, lamp')
  await expect(details).toContainText('A ring around a glowing ball.')
  expect(await database()`select handle, tags, product_type, size_text from catalog_products where id = ${id}`).toEqual([
    { handle: 'e2e-catalog-saturn', tags: ['glow', 'lamp'], product_type: 'Lamp', size_text: '12 x 12 x 18 in' },
  ])

  // A second product of the same name takes the next number; given the first one's address, it is refused
  await page.goto('/products?collection=e2e-catalog-lamps')
  const second = await addProduct(page, renamed, lamps)
  expect(await database()`select handle from catalog_products where id = ${second}`).toEqual([{ handle: 'e2e-catalog-saturn-2' }])
  await details.getByRole('button', { name: 'Edit' }).click()
  await edit.getByLabel('Address on the website').fill('e2e-catalog-saturn')
  await edit.getByRole('button', { name: 'Save' }).click()
  await expect(edit.getByText('That address is taken.')).toBeVisible()
  await edit.getByRole('button', { name: 'Cancel' }).click()
  await edit.getByRole('button', { name: 'Discard' }).click()
  await expect(edit).toBeHidden()

  // On the website and off again, saved as it is flipped
  await page.goto(`/products/${id}`)
  await onWebsite.click()
  await expect(onWebsite).toHaveAttribute('aria-checked', 'true')
  await expect.poll(async () => (await database()`select on_website from catalog_products where id = ${id}`)[0].on_website).toBe(true)
  // On the website: its page there is one press away, at the top and in Details, in a new tab. Never followed here
  await expect(viewOnWebsite).toHaveAttribute('href', 'https://www.squarage.com/products/e2e-catalog-saturn')
  await expect(viewOnWebsite).toHaveAttribute('target', '_blank')
  await expect(details.getByRole('link', { name: /^\/products\/e2e-catalog-saturn/ })).toHaveAttribute('href', 'https://www.squarage.com/products/e2e-catalog-saturn')
  await page.goto('/products?collection=e2e-catalog-lamps')
  const card = page.getByRole('link', { name: renamed }).filter({ has: page.getByText('Off the website') })
  await expect(page.getByRole('link', { name: renamed })).toHaveCount(2)
  await expect(card).toHaveCount(1)
  await page.goto(`/products/${id}`)
  await onWebsite.click()
  await expect(onWebsite).toHaveAttribute('aria-checked', 'false')
  await expect.poll(async () => (await database()`select on_website from catalog_products where id = ${id}`)[0].on_website).toBe(false)
  await expect(viewOnWebsite).toHaveCount(0)

  // Under its collection's tab and All, with its price; not under the other collection
  await page.goto('/products?collection=e2e-catalog-lamps')
  await expect(page.getByRole('link', { name: renamed })).toHaveCount(2)
  await expect(card).toHaveCount(2)
  await expect(page.getByRole('link', { name: renamed }).first()).toHaveAccessibleDescription('$0 Shipping not set')
  await page.goto('/products?collection=e2e-catalog-mirrors')
  await expect(page.getByText('Nothing in this collection yet.')).toBeVisible()
  await page.goto('/products?collection=e2e-catalog-nowhere')
  await expect(page.getByRole('navigation', { name: 'Collections' }).getByRole('link', { name: 'All' })).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('link', { name: renamed })).toHaveCount(2)

  // A collection with products cannot go; an empty one can
  await page.getByRole('button', { name: 'Collections' }).click()
  await collections.getByRole('button', { name: `Collection actions: ${lamps}` }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const confirmCollection = page.getByRole('dialog', { name: 'Delete this collection?' })
  await confirmCollection.getByRole('button', { name: 'Delete' }).click()
  await expect(confirmCollection.getByText('Move its products first.')).toBeVisible()
  await confirmCollection.getByRole('button', { name: 'Cancel' }).click()
  await collections.getByRole('button', { name: `Collection actions: ${mirrors}` }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await confirmCollection.getByRole('button', { name: 'Delete' }).click()
  await expect(confirmCollection).toBeHidden()
  await expect.poll(() => ourTabs(page)).toEqual([lamps])
  await collections.getByRole('button', { name: 'Done' }).click()

  // Deleted, it asks first; its variant goes with it
  await page.goto(`/products/${id}`)
  await page.getByRole('button', { name: 'Product actions' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete this product?' })
  await expect(confirm).toContainText('Its options, prices and photos go with it. Orders keep their items.')
  await confirm.getByRole('button', { name: 'Delete' }).click()
  await confirm.getByRole('button', { name: 'Delete for good?' }).click()
  await expect(page).toHaveURL(`${baseURL}/products`)
  expect(await database()`select id from catalog_products where id = ${id}`).toEqual([])
  expect(await database()`select id from catalog_variants where product_id = ${id}`).toEqual([])

  // Gone, its address is not found
  await page.goto(`/products/${id}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Page not found' })).toBeVisible()
  expect(errors).toEqual([])
})

test('a creator is turned back from Products, and a direct call to add one is refused', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(creator, baseURL)])
  await page.goto('/products')
  await expect(page).toHaveURL(`${baseURL}/`)
  await page.goto(`/products/${crypto.randomUUID()}`)
  await expect(page).toHaveURL(`${baseURL}/`)
  const title = `${PREFIX}slipped in`
  expect(await callAction(page, baseURL, '/', 'catalog/actions.ts', 'createProduct', { title, collectionId: null })).toContain('You cannot do that.')
  expect(await database()`select id from catalog_products where title = ${title}`).toEqual([])
})

/** The card on the product's page with this title. */
const card = (page: Page, title: string) => page.locator('section').filter({ has: page.getByRole('heading', { level: 3, name: title, exact: true }) })
/** The product's variants as stored, in their order. */
const variantsOf = async (productId: string) =>
  (await database()`select option_values, price_cents, weight_lb, for_sale from catalog_variants where product_id = ${productId} order by position, id`).map((v) => ({
    values: v.option_values,
    price: v.price_cents,
    weight: v.weight_lb,
    forSale: v.for_sale,
  }))

test("an admin: a product's options and its one price, its variants added, priced apart and back to one, moved and removed, never the last", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/products')
  const id = await addProduct(page, `${PREFIX}Bench`, null)
  const prices = card(page, 'Options and prices')
  // The variants, in the card's list: names and swatches only, never a price or a weight
  const list = prices.getByRole('group', { name: 'Options list' })
  const onePrice = prices.getByLabel('Price', { exact: true })
  const savePrice = prices.getByRole('button', { name: 'Save', exact: true })

  // A new product: no options, one variant named Default, one price of $0; nothing to add until it has an option
  await expect(list.getByText('Default', { exact: true })).toBeVisible()
  await expect(onePrice).toHaveValue('$0')
  await expect(savePrice).toBeDisabled()
  await expect(prices.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0)
  await expect(prices.getByRole('button', { name: /Choose photo/ })).toHaveCount(0)

  // The option Color: the one there is gets what it is for the ones you have
  await prices.getByRole('button', { name: 'Edit', exact: true }).click()
  const options = page.getByRole('dialog', { name: 'Options' })
  await options.getByRole('button', { name: 'Add an option' }).click()
  await options.getByLabel('Option 1').fill('Color')
  await options.getByLabel('What is it for the ones you have?').fill('Natural')
  await options.getByRole('button', { name: 'Save' }).click()
  await expect(options).toBeHidden()
  await expect(list.getByText('Natural', { exact: true })).toBeVisible()
  expect(await database()`select option_names from catalog_products where id = ${id}`).toEqual([{ option_names: ['Color'] }])
  expect(await variantsOf(id)).toEqual([{ values: ['Natural'], price: 0, weight: null, forSale: true }])
  // Natural is not one of the website's colours for this kind of product: a pale ring, and the card says so
  await expect(list.getByText('No colour on file')).toHaveCount(1)
  await expect(list.locator('[data-swatch="none"]')).toHaveCount(1)
  await expect(prices.getByText("On the website: The name on each colour's button.")).toBeVisible()

  // The one price: a field on the card, saved for every variant
  await onePrice.fill('450')
  await savePrice.click()
  await expect.poll(async () => (await variantsOf(id)).map((v) => v.price)).toEqual([45000])
  await expect(savePrice).toBeDisabled()
  // Its weight is the Shipping card's: put in straight, to see that nothing here touches it
  await database()`update catalog_variants set weight_lb = 30 where product_id = ${id}`

  // Added: no price and no weight asked. The database gives it the last one's price (the product's one price) and weight,
  // though this page has not seen the weight just set
  const variant = (title: string) => page.getByRole('dialog', { name: title })
  const add = async (color: string) => {
    await prices.getByRole('button', { name: 'Add', exact: true }).click()
    const dialog = variant('New variant')
    await expect(dialog.getByLabel('Price')).toHaveCount(0)
    await expect(dialog.getByLabel('Weight')).toHaveCount(0)
    await dialog.getByLabel('Color').fill(color)
    await dialog.getByRole('button', { name: 'Save' }).click()
    return dialog
  }
  await expect(await add('Black')).toBeHidden()
  // The same values as another, trimmed and without case, are refused
  const again = await add(' black ')
  await expect(again.getByText('Another one already has these options.')).toBeVisible()
  await again.getByLabel('Color').fill('Walnut')
  await again.getByRole('switch', { name: 'For sale' }).click()
  await again.getByRole('button', { name: 'Save' }).click()
  await expect(again).toBeHidden()
  await expect(list.getByText('Not for sale', { exact: true })).toHaveCount(1)
  expect(await variantsOf(id)).toEqual([
    { values: ['Natural'], price: 45000, weight: 30, forSale: true },
    { values: ['Black'], price: 45000, weight: 30, forSale: true },
    { values: ['Walnut'], price: 45000, weight: 30, forSale: false },
  ])
  // Black is one of the website's colours: a splotch of it. The list shows no price and no weight
  await expect(list.getByRole('row').filter({ hasText: 'Black' }).locator('[data-swatch="colour"]')).toHaveCount(1)
  await expect(list).not.toContainText('$')
  await expect(list).not.toContainText('lb')
  await expect(prices.getByText('One price for every option.')).toBeVisible()

  // The one price changed: every variant, and nothing else of them
  await onePrice.fill('475')
  await savePrice.click()
  await expect.poll(async () => (await variantsOf(id)).map((v) => [v.price, v.weight])).toEqual([[47500, 30], [47500, 30], [47500, 30]])

  // Priced apart, from the small menu beside the price: a price for each colour, and Black its own
  await prices.getByRole('button', { name: 'Price choices' }).click()
  await page.getByRole('menuitem', { name: 'Different prices by Color' }).click()
  const byOption = prices.getByRole('group', { name: 'Prices' })
  await expect(byOption.getByRole('columnheader', { name: 'Price by Color' })).toBeVisible()
  await expect(onePrice).toHaveCount(0)
  await byOption.getByRole('button', { name: 'Black', exact: true }).click()
  const price = page.getByRole('dialog', { name: 'Price: Black' })
  await expect(price.getByLabel('Price')).toHaveValue('$475')
  await price.getByLabel('Price').fill('500')
  await price.getByRole('button', { name: 'Save' }).click()
  await expect(price).toBeHidden()
  await expect.poll(async () => (await variantsOf(id)).map((v) => v.price)).toEqual([47500, 50000, 47500])
  await expect(byOption.getByRole('row').filter({ hasText: 'Black' })).toContainText('$500')
  // With prices that differ a new one asks its price, starting from the last one's while no colour is typed
  await prices.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(variant('New variant').getByLabel('Price')).toHaveValue('$475')
  await variant('New variant').getByRole('button', { name: 'Cancel' }).click()
  await expect(variant('New variant')).toBeHidden()

  // A variant's own dialog has no price and no weight, and saving it changes neither
  await list.getByRole('button', { name: 'Walnut', exact: true }).click()
  await expect(variant('Walnut').getByLabel('Price')).toHaveCount(0)
  await expect(variant('Walnut').getByLabel('Weight')).toHaveCount(0)
  await variant('Walnut').getByRole('switch', { name: 'For sale' }).click()
  await variant('Walnut').getByRole('button', { name: 'Save' }).click()
  await expect(variant('Walnut')).toBeHidden()
  await expect(list.getByText('Not for sale', { exact: true })).toHaveCount(0)
  expect((await variantsOf(id))[2]).toEqual({ values: ['Walnut'], price: 47500, weight: 30, forSale: true })

  // Back to one price for all
  await prices.getByRole('button', { name: 'Use one price for all' }).click()
  const one = page.getByRole('dialog', { name: 'One price for all' })
  await expect(one.getByText('Every option will cost this.')).toBeVisible()
  await one.getByLabel('Price').fill('450')
  await one.getByRole('button', { name: 'Save' }).click()
  await expect(one).toBeHidden()
  await expect.poll(async () => (await variantsOf(id)).map((v) => [v.price, v.weight])).toEqual([[45000, 30], [45000, 30], [45000, 30]])
  await expect(onePrice).toHaveValue('$450')
  await expect(byOption).toHaveCount(0)

  // Moved earlier, from its row's menu
  await prices.getByRole('button', { name: 'Variant actions: Walnut' }).click()
  await expect(page.getByRole('menuitem', { name: 'Move later' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Move earlier' }).click()
  await expect.poll(async () => (await variantsOf(id)).map((v) => v.values[0])).toEqual(['Natural', 'Walnut', 'Black'])

  // Removed, asked first: a photo tied to it is tied to none
  const [black] = await database()`select id from catalog_variants where product_id = ${id} and option_values = '["Black"]'::jsonb`
  const photo = crypto.randomUUID()
  await database()`insert into catalog_photos (id, product_id, url, pathname, width, height, content_type, bytes, variant_id)
    values (${photo}, ${id}, '/images/kit/chair.svg', ${`catalog/${id}/chair.svg`}, 10, 10, 'image/svg+xml', 100, ${black.id})`
  await list.getByRole('button', { name: 'Black', exact: true }).click()
  await variant('Black').getByRole('button', { name: 'Remove' }).click()
  await variant('Black').getByRole('button', { name: 'Remove for good?' }).click()
  await expect(variant('Black')).toBeHidden()
  await expect(list.getByText('Black', { exact: true })).toHaveCount(0)
  expect(await database()`select variant_id from catalog_photos where id = ${photo}`).toEqual([{ variant_id: null }])

  // Removing the option would make the two the same: refused
  await prices.getByRole('button', { name: 'Edit', exact: true }).click()
  await options.getByRole('button', { name: 'Remove Color' }).click()
  await options.getByRole('button', { name: 'Remove for good?' }).click()
  await expect(options.getByText('Two of them would be the same. Remove one first.')).toBeVisible()
  await options.getByRole('button', { name: 'Cancel' }).click()
  await expect(options).toBeHidden()

  // One removed; the last cannot be
  await list.getByRole('button', { name: 'Natural', exact: true }).click()
  await variant('Natural').getByRole('button', { name: 'Remove' }).click()
  await variant('Natural').getByRole('button', { name: 'Remove for good?' }).click()
  await expect(variant('Natural')).toBeHidden()
  await expect(prices.getByRole('button', { name: 'Variant actions: Walnut' })).toHaveCount(0)
  await list.getByRole('button', { name: 'Walnut', exact: true }).click()
  await variant('Walnut').getByRole('button', { name: 'Remove' }).click()
  await variant('Walnut').getByRole('button', { name: 'Remove for good?' }).click()
  await expect(variant('Walnut').getByText('A product needs at least one.')).toBeVisible()
  await variant('Walnut').getByRole('button', { name: 'Cancel' }).click()
  await expect(variant('Walnut')).toBeHidden()
  expect(await variantsOf(id)).toEqual([{ values: ['Walnut'], price: 45000, weight: 30, forSale: true }])

  // With one left, the option can go: its value goes with it
  await prices.getByRole('button', { name: 'Edit', exact: true }).click()
  await options.getByRole('button', { name: 'Remove Color' }).click()
  await options.getByRole('button', { name: 'Remove for good?' }).click()
  await expect(options).toBeHidden()
  await expect(list.getByText('Default', { exact: true })).toBeVisible()
  expect(await database()`select option_names from catalog_products where id = ${id}`).toEqual([{ option_names: [] }])
  expect(await variantsOf(id)).toEqual([{ values: [], price: 45000, weight: 30, forSale: true }])
  expect(errors).toEqual([])
})

test("a product whose sizes differ in price: a price for each size, set on every colour of it; a price a page no longer has is refused", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const { id, variantIds } = await makeProduct('Rack', ['Color', 'Size'], [['Birch', 'Small'], ['Birch', 'Large'], ['Oak', 'Small'], ['Oak', 'Large']])
  await database()`update catalog_variants set price_cents = case when option_values ->> 1 = 'Small' then 35000 else 55000 end, weight_lb = 12 where product_id = ${id}`
  await page.goto(`/products/${id}`)
  const prices = card(page, 'Options and prices')
  const byOption = prices.getByRole('group', { name: 'Prices' })
  // Grouped by the option that sets the price: two rows, not four, and no one price field
  await expect(byOption.getByRole('columnheader', { name: 'Price by Size' })).toBeVisible()
  await expect(byOption.getByRole('row')).toHaveText(['Price by Size', 'Small$350', 'Large$550'])
  await expect(prices.getByLabel('Price', { exact: true })).toHaveCount(0)
  await expect(prices.getByRole('group', { name: 'Options list' })).not.toContainText('$')

  await byOption.getByRole('button', { name: 'Large', exact: true }).click()
  const price = page.getByRole('dialog', { name: 'Price: Large' })
  await price.getByLabel('Price').fill('600')
  await price.getByRole('button', { name: 'Save' }).click()
  await expect(price).toBeHidden()
  await expect.poll(async () => (await variantsOf(id)).map((v) => [v.values.join('/'), v.price, v.weight])).toEqual([
    ['Birch/Small', 35000, 12], ['Birch/Large', 60000, 12], ['Oak/Small', 35000, 12], ['Oak/Large', 60000, 12],
  ])

  // Called straight: a value the product no longer has, another product's variant, a price below zero. Nothing is written
  const other = await makeProduct('Another rack', ['Color'], [['Birch']])
  expect(await act(page, baseURL, 'savePrices', { productId: id, scope: { kind: 'option', at: 1, value: 'Medium' }, priceCents: 1 })).toContain('The options have changed.')
  expect(await act(page, baseURL, 'savePrices', { productId: id, scope: { kind: 'variant', variantId: other.variantIds[0] }, priceCents: 1 })).toContain('That one is gone.')
  expect(await act(page, baseURL, 'savePrices', { productId: id, scope: { kind: 'all' }, priceCents: -1 })).toContain('A price cannot be below zero.')
  expect(await act(page, baseURL, 'savePrices', { productId: id, scope: { kind: 'variant', variantId: variantIds[0] }, priceCents: 36000 })).toContain(OK)
  expect((await variantsOf(id)).map((v) => v.price)).toEqual([36000, 60000, 35000, 60000])
  expect((await variantsOf(other.id)).map((v) => v.price)).toEqual([100])
  // Now no single option sets the price: a price for each variant
  await page.reload()
  await expect(byOption.getByRole('row')).toHaveText(['Price', 'Birch / Small$360', 'Birch / Large$600', 'Oak / Small$350', 'Oak / Large$600'])

  // One price for all
  await prices.getByRole('button', { name: 'Use one price for all' }).click()
  const one = page.getByRole('dialog', { name: 'One price for all' })
  await one.getByLabel('Price').fill('450')
  await one.getByRole('button', { name: 'Save' }).click()
  await expect(one).toBeHidden()
  await expect.poll(async () => (await variantsOf(id)).map((v) => [v.price, v.weight])).toEqual([[45000, 12], [45000, 12], [45000, 12], [45000, 12]])
  await expect(prices.getByLabel('Price', { exact: true })).toHaveValue('$450')
  expect(errors).toEqual([])
})

test("a new variant on a product priced by size starts at the price of the size typed, and the product stays priced by size; a size it does not have says the price was copied", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const { id } = await makeProduct('Rack new size', ['Color', 'Size'], [['Birch', 'Small'], ['Birch', 'Large'], ['Oak', 'Small'], ['Oak', 'Large']])
  await database()`update catalog_variants set price_cents = case when option_values ->> 1 = 'Small' then 35000 else 55000 end, weight_lb = 12 where product_id = ${id}`
  await page.goto(`/products/${id}`)
  const prices = card(page, 'Options and prices')
  const byOption = prices.getByRole('group', { name: 'Prices' })
  await prices.getByRole('button', { name: 'Add', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New variant' })
  // The last variant is Oak / Large: its price, said to be copied
  await expect(dialog.getByLabel('Price', { exact: true })).toHaveValue('$550')
  await expect(dialog.getByText('Copied from Large. Check it.')).toBeVisible()
  await dialog.getByLabel('Color').fill('Maple')
  await dialog.getByLabel('Size').fill('Small')
  await expect(dialog.getByLabel('Price', { exact: true })).toHaveValue('$350')
  await expect(dialog.getByText('The price for Small.')).toBeVisible()
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(async () => (await variantsOf(id)).map((v) => [v.values.join('/'), v.price, v.weight]).at(-1)).toEqual(['Maple/Small', 35000, 12])
  // Still two prices by size, not a price for each of five
  await expect(byOption.getByRole('row')).toHaveText(['Price by Size', 'Small$350', 'Large$550'])
  expect(errors).toEqual([])
})

test("the database compares option values by sameValues' own rule: trimmed, without case, in their places", async () => {
  const shapes: [string[], string[]][] = [
    [[], []],
    [['Natural'], ['Natural']],
    [['Natural'], ['natural']],
    [[' Natural\t', 'LARGE'], ['natural', 'Large ']],
    [['\u00a0Oak\u3000'], ['OAK']],
    [['Crème'], ['CRÈME']],
    [['ΣΑΣ'], ['σασ']],
    [['İ'], ['i']],
    [['Natural'], ['Black']],
    [['Natural'], ['Natural', 'Large']],
    [['Natural', 'Large'], ['Large', 'Natural']],
    [['Nat ural'], ['Natural']],
    [['a\u200bb'], ['ab']],
  ]
  for (const [a, b] of shapes) {
    const [[row]] = (await send([sql`select ${sameValuesSql(sql`${JSON.stringify(a)}::jsonb`, sql`${JSON.stringify(b)}::jsonb`)} as same`])) as { same: boolean }[][]
    expect(row.same, `${JSON.stringify(a)} and ${JSON.stringify(b)}`).toBe(sameValues(a, b))
  }
  // both answers happen: the shapes prove something either way
  expect(shapes.map(([a, b]) => sameValues(a, b))).toEqual(expect.arrayContaining([true, false]))
})

test("the database names a picked order line by lineTitle's own rule: the bare title, one value, two values", async () => {
  const shapes: [string, string[]][] = [
    ['The Holly', []],
    ['The Chuck', ['Yellow']],
    ['The Shoe Rack', ['Oak', 'Large']],
    ['Mateo Posé', ['Rosé', ' Wide ']],
  ]
  for (const [title, values] of shapes) {
    const [[row]] = (await send([sql`select ${lineTitleOf(sql`${title}::text`, sql`${JSON.stringify(values)}::jsonb`)} as title`])) as { title: string }[][]
    expect(row.title, `${title} with ${values.length} value(s)`).toBe(lineTitle(title, values))
  }
  expect(shapes.map(([title, values]) => lineTitle(title, values))).toEqual(['The Holly', 'The Chuck, Yellow', 'The Shoe Rack, Oak / Large', 'Mateo Posé, Rosé /  Wide '])
})

// Review focus: a product never ends with no variant, nor with two variants of the same values, whatever two
// tabs do at once. Each pair runs one after the other in both orders, and then together under a held lock: the
// product's row held on a session of the test's own while both calls are sent, until the database shows both
// waiting on it, then let go. Take the lock out of the actions and neither call waits (the poll fails); take
// the count or the not-exists out of the write and both land (the outcome fails).
const HELD_TEST_MS = 90_000

/** A product made straight in the tests' database: its option names and one variant for each list of values, in that order. */
async function makeProduct(name: string, optionNames: string[], variants: string[][]): Promise<{ id: string; variantIds: string[] }> {
  const id = crypto.randomUUID()
  const variantIds = variants.map(() => crypto.randomUUID())
  await database().transaction((tx) => [
    tx`insert into catalog_products (id, handle, title, option_names) values (${id}, ${`${HANDLE_PREFIX}${id}`}, ${`${PREFIX}${name}`}, ${JSON.stringify(optionNames)}::jsonb)`,
    ...variants.map((values, position) => tx`insert into catalog_variants (id, product_id, position, option_values, price_cents) values (${variantIds[position]}, ${id}, ${position}, ${JSON.stringify(values)}::jsonb, 100)`),
  ])
  return { id, variantIds }
}
/** A catalog action, called the way the page calls it, as whoever the context's cookie names. */
const act = (page: Page, baseURL: string | undefined, name: string, input: unknown) => callAction(page, baseURL, '/products', 'catalog/actions.ts', name, input)
const OK = '"ok":true'
const valuesOf = async (productId: string) => (await variantsOf(productId)).map((v) => v.values)

test('two removes of the last two, one after the other in either order: one stays, the second is refused', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  for (const order of [[0, 1], [1, 0]]) {
    const { id, variantIds } = await makeProduct(`two removes ${order}`, ['Color'], [['Natural'], ['Black']])
    expect(await act(page, baseURL, 'removeVariant', { id: variantIds[order[0]] })).toContain(OK)
    expect(await act(page, baseURL, 'removeVariant', { id: variantIds[order[1]] })).toContain('A product needs at least one.')
    expect(await valuesOf(id)).toHaveLength(1)
  }
})

test('two removes of the last two at once, both held at the lock: one stays, the other is refused', async ({ page, context, baseURL }) => {
  test.setTimeout(HELD_TEST_MS)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id, variantIds } = await makeProduct('two removes at once', ['Color'], [['Natural'], ['Black']])
  const answers = await whileRowLocked(
    'catalog_products',
    id,
    () => Promise.all(variantIds.map((variant) => act(page, baseURL, 'removeVariant', { id: variant }))),
    async (settled) => {
      expect(settled()).toBe(false)
      expect(await valuesOf(id)).toHaveLength(2)
    },
    2,
  )
  expect(answers.filter((answer) => answer.includes(OK))).toHaveLength(1)
  expect(answers.filter((answer) => answer.includes('A product needs at least one.'))).toHaveLength(1)
  expect(await valuesOf(id)).toHaveLength(1)
})

test('two adds of the same values, one after the other in either order: one lands, the second is refused', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  for (const [first, second] of [['Black', ' BLACK '], [' BLACK ', 'Black']]) {
    const { id } = await makeProduct(`two adds ${first}`, ['Color'], [['Natural']])
    const input = (color: string) => ({ productId: id, values: [color], priceCents: 100, weightLb: null, forSale: true })
    expect(await act(page, baseURL, 'addVariant', input(first))).toContain(OK)
    expect(await act(page, baseURL, 'addVariant', input(second))).toContain('Another one already has these options.')
    expect(await valuesOf(id)).toEqual([['Natural'], [first.trim()]])
  }
})

test('two adds of the same values at once, both held at the lock: one lands, the other is refused', async ({ page, context, baseURL }) => {
  test.setTimeout(HELD_TEST_MS)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id } = await makeProduct('two adds at once', ['Color'], [['Natural']])
  const answers = await whileRowLocked(
    'catalog_products',
    id,
    () => Promise.all(['Black', 'black'].map((color) => act(page, baseURL, 'addVariant', { productId: id, values: [color], priceCents: 100, weightLb: null, forSale: true }))),
    async (settled) => {
      expect(settled()).toBe(false)
      expect(await valuesOf(id)).toEqual([['Natural']])
    },
    2,
  )
  expect(answers.filter((answer) => answer.includes(OK))).toHaveLength(1)
  expect(answers.filter((answer) => answer.includes('Another one already has these options.'))).toHaveLength(1)
  const values = await valuesOf(id)
  expect(values).toHaveLength(2)
  expect(sameValues(values[1], ['Black'])).toBe(true)
})

test('an option removed while a variant is added, both held at the lock: never two alike, never a value missing', async ({ page, context, baseURL }) => {
  test.setTimeout(HELD_TEST_MS)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id } = await makeProduct('names and an add at once', ['Color', 'Size'], [['Natural', 'Large']])
  const answers = await whileRowLocked(
    'catalog_products',
    id,
    () =>
      Promise.all([
        act(page, baseURL, 'addVariant', { productId: id, values: ['Natural', 'Small'], priceCents: 100, weightLb: null, forSale: true }),
        act(page, baseURL, 'saveOptionNames', { id, names: ['Color'] }),
      ]),
    async (settled) => {
      expect(settled()).toBe(false)
      expect(await valuesOf(id)).toEqual([['Natural', 'Large']])
    },
    2,
  )
  // Whichever went first, the other sees it: the add first makes the removal leave two alike (refused); the
  // removal first leaves one value where the add brings two (refused)
  expect(answers.filter((answer) => answer.includes(OK))).toHaveLength(1)
  const [{ option_names: names }] = await database()`select option_names from catalog_products where id = ${id}`
  const values = await valuesOf(id)
  for (const value of values) expect(value).toHaveLength(names.length)
  for (const [at, value] of values.entries()) for (const other of values.slice(at + 1)) expect(sameValues(value, other)).toBe(false)
})

test("the last option removed: the product's photos tied to its one variant are tied to none, in the same write; another product's stay", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id, variantIds } = await makeProduct('last option and a photo', ['Color'], [['Walnut']])
  const other = await makeProduct('another with a photo', ['Color'], [['Walnut']])
  const tie = async (productId: string, variantId: string) => {
    const photo = crypto.randomUUID()
    await database()`insert into catalog_photos (id, product_id, url, pathname, width, height, content_type, bytes, variant_id)
      values (${photo}, ${productId}, '/images/kit/chair.svg', ${`catalog/${productId}/chair.svg`}, 10, 10, 'image/svg+xml', 100, ${variantId})`
    return photo
  }
  const ours = await tie(id, variantIds[0])
  const theirs = await tie(other.id, other.variantIds[0])
  expect(await act(page, baseURL, 'saveOptionNames', { id, names: [] })).toContain(OK)
  expect(await valuesOf(id)).toEqual([[]])
  expect(await database()`select variant_id from catalog_photos where id = ${ours}`).toEqual([{ variant_id: null }])
  expect(await database()`select variant_id from catalog_photos where id = ${theirs}`).toEqual([{ variant_id: other.variantIds[0] }])
})

// The labs design a product is made from

/** The labs design picker in the dialog with this name: its tiles, its search and its filter. */
function picker(page: Page, dialogName: string) {
  const dialog = page.getByRole('dialog', { name: dialogName })
  return {
    dialog,
    tile: (name: string) => dialog.getByRole('group', { name: 'Labs designs' }).getByRole('button', { name, exact: true }),
    search: (text: string) => dialog.getByRole('textbox', { name: 'Search designs' }).fill(text),
    show: (filter: 'All' | 'Presets' | 'Saved') => dialog.getByRole('group', { name: 'Show' }).getByRole('button', { name: filter }).click(),
  }
}

test("an admin: a product made from a preset shows its drawing and name, then a saved design, then none; a saved design's name is never offered", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const saved = await insertE2EDesign()
  const title = `${PREFIX}Console table`

  // The picker first: searched without case, filtered by kind
  await page.goto('/products')
  await page.getByRole('button', { name: 'Add product' }).click()
  const add = picker(page, 'New product')
  await add.show('Saved')
  await expect(add.tile(saved.name)).toBeVisible()
  await expect(add.tile('Console')).toHaveCount(0)
  await add.show('Presets')
  await add.search('cONSOLE')
  await expect(add.tile('Console')).toBeVisible()
  await expect(add.tile(saved.name)).toHaveCount(0)
  await add.search('no design is called this')
  await expect(add.dialog.getByText('No designs match.')).toBeVisible()

  // A preset offers its labs name; a saved design offers none; back to the preset, its name again
  await add.search('')
  await add.tile('Console').click()
  await expect(add.tile('Console')).toHaveAttribute('aria-pressed', 'true')
  await add.dialog.getByRole('button', { name: 'Next' }).click()
  await expect(add.dialog.getByLabel('Name')).toHaveValue('Console')
  await add.dialog.getByRole('button', { name: 'Back' }).click()
  await add.show('Saved')
  await add.tile(saved.name).click()
  await add.dialog.getByRole('button', { name: 'Next' }).click()
  await expect(add.dialog.getByLabel('Name')).toHaveValue('')
  await add.dialog.getByRole('button', { name: 'Back' }).click()
  await add.show('All')
  await add.tile('Console').click()
  await add.dialog.getByRole('button', { name: 'Next' }).click()
  await expect(add.dialog.getByLabel('Name')).toHaveValue('Console')
  await add.dialog.getByLabel('Name').fill(title)
  await add.dialog.getByRole('button', { name: 'Add' }).click()
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible()
  const id = page.url().split('/').at(-1)!
  expect(await database()`select design_id from catalog_products where id = ${id}`).toEqual([{ design_id: 'preset-console' }])

  // The Design card: the drawing, the name, Preset, Open labs in a new tab with the line saying what to pick
  const design = card(page, 'Design')
  await expect(design.getByRole('img', { name: 'The drawing of Console' })).toHaveAttribute('src', '/presets/preset-console.svg')
  await expect(design.getByText('Console', { exact: true })).toBeVisible()
  await expect(design.getByText('Preset', { exact: true })).toBeVisible()
  const labs = design.getByRole('link', { name: /Open labs/ })
  await expect(labs).toHaveAttribute('href', 'https://labs.squarage.com/design')
  await expect(labs).toHaveAttribute('target', '_blank')
  await expect(design.getByText('Pick Console in the Designs list.')).toBeVisible()
  const presetDrawing = await page.request.get('/presets/preset-console.svg')
  expect(presetDrawing.status()).toBe(200)
  expect(presetDrawing.headers()).toMatchObject({
    'content-type': 'image/svg+xml',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
  })
  // Any other answer keeps the app's own policy
  expect((await page.request.get('/products')).headers()['content-security-policy']).toBe("frame-ancestors 'none'")

  // Changed to the saved design: its drawing from its own route, an image that runs nothing
  await design.getByRole('button', { name: 'Change' }).click()
  const change = picker(page, 'Labs design')
  await expect(change.tile('Console')).toHaveAttribute('aria-pressed', 'true')
  await change.show('Saved')
  await change.tile(saved.name).click()
  await change.dialog.getByRole('button', { name: 'Use this design' }).click()
  await expect(change.dialog).toBeHidden()
  const thumb = `/products/designs/${saved.id}/thumb`
  await expect(design.getByRole('img', { name: `The drawing of ${saved.name}` })).toHaveAttribute('src', thumb)
  await expect(design.getByText('Saved design', { exact: true })).toBeVisible()
  expect(await database()`select design_id from catalog_products where id = ${id}`).toEqual([{ design_id: saved.id }])
  const drawing = await page.request.get(thumb)
  expect(drawing.status()).toBe(200)
  expect(drawing.headers()).toMatchObject({
    'content-type': 'image/svg+xml',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'cache-control': 'private, max-age=3600',
  })
  expect(await drawing.text()).toContain('<path d="M1 1 L9 9"')
  expect((await page.request.get(`/products/designs/${saved.id}-not-there/thumb`)).status()).toBe(404)
  expect((await page.request.get('/products/designs/preset-console/thumb')).status()).toBe(404)

  // Changed to No design: the button says so, and the card asks to Choose
  await design.getByRole('button', { name: 'Change' }).click()
  await change.dialog.getByRole('button', { name: 'No design' }).click()
  await expect(change.dialog.getByRole('group', { name: 'Labs designs' }).getByRole('button', { pressed: true })).toHaveCount(0)
  await change.dialog.getByRole('button', { name: 'Use no design' }).click()
  await expect(change.dialog).toBeHidden()
  await expect(design.getByText('No labs design.')).toBeVisible()
  await expect(design.getByRole('button', { name: 'Choose' })).toBeVisible()
  expect(await database()`select design_id from catalog_products where id = ${id}`).toEqual([{ design_id: null }])
  expect(errors).toEqual([])
})

test('a design labs no longer has: the card says so and offers Change; an id labs never had is refused', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/products')
  const id = await addProduct(page, `${PREFIX}Orphan`, null)
  const design = card(page, 'Design')
  await expect(design.getByText('No labs design.')).toBeVisible()

  // Stored straight in the database, as if labs had deleted it since: a saved id, then a preset id
  for (const gone of [`${E2E_DESIGN}missing-${crypto.randomUUID().slice(0, 8)}`, 'preset-not-in-labs']) {
    await database()`update catalog_products set design_id = ${gone} where id = ${id}`
    await page.reload()
    await expect(design.getByText('This design is no longer in labs.')).toBeVisible()
    await expect(design.getByRole('img')).toHaveCount(0)
    await expect(design.getByRole('button', { name: 'Change' })).toBeVisible()
  }

  // Change: nothing is chosen to start; a preset picked replaces it
  await design.getByRole('button', { name: 'Change' }).click()
  const change = picker(page, 'Labs design')
  await expect(change.dialog.getByRole('group', { name: 'Labs designs' }).getByRole('button', { pressed: true })).toHaveCount(0)
  await change.tile('Tall Corner').click()
  await change.dialog.getByRole('button', { name: 'Use this design' }).click()
  await expect(change.dialog).toBeHidden()
  await expect(design.getByText('Pick Tall Corner in the Designs list.')).toBeVisible()
  expect(await database()`select design_id from catalog_products where id = ${id}`).toEqual([{ design_id: 'preset-full-corner' }])

  // A direct call naming a design labs does not have is refused, and the product keeps its own
  expect(await callAction(page, baseURL, '/', 'catalog/actions.ts', 'setProductDesign', { id, designId: 'preset-not-in-labs' })).toContain('That design is no longer in labs.')
  expect(await database()`select design_id from catalog_products where id = ${id}`).toEqual([{ design_id: 'preset-full-corner' }])
  expect(errors).toEqual([])
})

test("a creator is refused a saved design's drawing, and nobody signed in is sent to sign in", async ({ page, context, baseURL }) => {
  const saved = await insertE2EDesign()
  const thumb = `/products/designs/${saved.id}/thumb`
  const signedOut = await page.request.get(thumb, { maxRedirects: 0 })
  expect(signedOut.status()).toBe(307)
  expect(signedOut.headers().location).toContain('/login')
  await context.addCookies([await sessionCookie(creator, baseURL)])
  const refused = await page.request.get(thumb, { maxRedirects: 0 })
  expect(refused.status()).toBe(403)
  expect(refused.headers()['content-type']).not.toContain('svg')
})

// Photos. The tests never reach the photo store: a photo's row is put in straight, its address a picture on the
// tests' own server and its pathname in its product's folder, as an upload would leave it. The upload itself is
// covered by the unit tests of upload.ts and the token route. The rows go with their product in the clean-up.
async function insertPhoto(productId: string, file: 'chair' | 'stool' | 'table', position: number, alt: string): Promise<string> {
  const id = crypto.randomUUID()
  await database()`insert into catalog_photos (id, product_id, position, url, pathname, alt, width, height, content_type, bytes)
    values (${id}, ${productId}, ${position}, ${`/images/kit/${file}.svg`}, ${`catalog/${productId}/${file}.svg`}, ${alt}, 400, 500, 'image/svg+xml', 1000)`
  return id
}
/** The product's photos as stored, in their order. */
const photosOf = async (productId: string) =>
  (await database()`select url, alt, variant_id, is_dimensions from catalog_photos where product_id = ${productId} order by position, id`).map((p) => ({
    file: String(p.url).split('/').at(-1),
    alt: p.alt,
    variant: p.variant_id,
    dimensions: p.is_dimensions,
  }))
/** The product's photos in their order, each as its alt text, the variant it belongs to and the option values it shows (what the website's shelf page reads). */
const slideshowOf = async (productId: string) =>
  (await database()`select alt, variant_id, option_values, position from catalog_photos where product_id = ${productId} order by position, id`).map((p) => ({
    alt: p.alt,
    variant: p.variant_id,
    shows: p.option_values,
    position: p.position,
  }))
/** A photo's row put in straight, tied to a variant and showing its values, as the app keeps them. */
async function insertTiedPhoto(productId: string, file: 'chair' | 'stool' | 'table', position: number, alt: string, variantId: string | null, shows: string[], isDimensions = false): Promise<string> {
  const id = crypto.randomUUID()
  await database()`insert into catalog_photos (id, product_id, position, url, pathname, alt, width, height, content_type, bytes, variant_id, option_values, is_dimensions)
    values (${id}, ${productId}, ${position}, ${`/images/kit/${file}.svg`}, ${`catalog/${productId}/${file}-${position}.svg`}, ${alt}, 400, 500, 'image/svg+xml', 1000, ${variantId}, ${JSON.stringify(shows)}::jsonb, ${isDimensions})`
  return id
}
/**
 * The collection whose products the website draws with its shelf page (handle `warped`: website.ts). The tests'
 * database may have it already; if not, one is made, titled as this spec's own so the clean-up takes it. A
 * collection that was there is left as it was: only this spec's product is put in it, and deleted after.
 */
async function shelfCollection(): Promise<string> {
  const [found] = await database()`select id from catalog_collections where handle = 'warped'`
  if (found) return String(found.id)
  const id = crypto.randomUUID()
  await database()`insert into catalog_collections (id, handle, title, position) values (${id}, 'warped', ${`${PREFIX}Warped`}, 999)`
  return id
}
/** The lead photo the Products grid shows for this product. */
const leadOnGrid = (page: Page, productId: string) => page.locator(`a[href="/products/${productId}"] img`)

test("an admin: a product's photos described, tied to an option, the dimensions drawing moved from one to another, reordered from the menu and by dragging, removed; the lead photo on the grid", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/products')
  const id = await addProduct(page, `${PREFIX}Photo desk`, null)
  await page.goto('/products')
  const other = await addProduct(page, `${PREFIX}Other desk`, null)
  // Two options, Black and Natural, put in straight: the options card has its own test
  await database()`update catalog_products set option_names = '["Color"]'::jsonb where id = ${id}`
  await database()`update catalog_variants set option_values = '["Black"]'::jsonb where product_id = ${id}`
  const [black] = await database()`select id from catalog_variants where product_id = ${id}`
  await database()`insert into catalog_variants (id, product_id, position, option_values, price_cents) values (${crypto.randomUUID()}, ${id}, 1, '["Natural"]'::jsonb, 0)`
  const [otherVariant] = await database()`select id from catalog_variants where product_id = ${other}`
  const chair = await insertPhoto(id, 'chair', 0, 'E2E chair')
  await insertPhoto(id, 'stool', 1, '')
  await insertPhoto(id, 'table', 2, 'E2E table')

  // One grid (the website gives this product one slideshow), in their order, each named by its alt text or its place, what it belongs to quiet under it
  await page.goto(`/products/${id}`)
  const photos = card(page, 'Photos')
  const tiles = photos.getByRole('button', { name: /^(E2E chair|E2E table|The desk from the front|Photo \d)$/ })
  await expect(tiles).toHaveText(['E2E chairEvery colour', 'Photo 2Every colour', 'E2E tableEvery colour'])
  await expect(photos.getByRole('region')).toHaveCount(0)
  await expect(photos.getByText('Drag a photo to reorder. This is the order the website shows.')).toBeVisible()
  const dialog = page.getByRole('dialog', { name: 'Photo' })
  const save = async () => {
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()
  }

  // Alt text. A photo's place is not the dialog's to change
  await tiles.nth(0).click()
  await expect(dialog.getByRole('button', { name: 'Move earlier' })).toHaveCount(0)
  await expect(dialog.getByText(/On the website: Read out for the photo/)).toBeVisible()
  await dialog.getByLabel('Alt text').fill('The desk from the front')
  await save()
  await expect(tiles.nth(0)).toHaveText('The desk from the frontEvery colour')

  // Tied to one option: it shows that option's values (what the website reads), and a splotch of the colour
  await tiles.nth(1).click()
  await dialog.getByLabel('Belongs to').selectOption({ label: 'Black' })
  await expect(dialog.locator('[data-swatch="colour"]')).toHaveCount(1)
  await save()
  await expect(tiles.nth(1)).toHaveText('Photo 2Black')
  await expect(tiles.nth(1).locator('[data-swatch="colour"]')).toHaveCount(1)
  expect((await photosOf(id))[1]).toEqual({ file: 'stool.svg', alt: '', variant: black.id, dimensions: false })
  expect((await slideshowOf(id))[1].shows).toEqual(['Black'])

  // The dimensions drawing belongs to every option: switched on, Belongs to goes back and waits
  await tiles.nth(1).click()
  await dialog.getByRole('switch', { name: 'Dimensions drawing' }).click()
  await expect(dialog.getByLabel('Belongs to')).toBeDisabled()
  await expect(dialog.getByLabel('Belongs to').locator('option:checked')).toHaveText('Every colour')
  await save()
  await expect(tiles.nth(1)).toHaveText('Photo 2Every colourDimensions')
  expect((await photosOf(id))[1]).toEqual({ file: 'stool.svg', alt: '', variant: null, dimensions: true })
  expect((await slideshowOf(id))[1].shows).toEqual([])

  // Made the drawing on another photo, it leaves the first: one per product
  await tiles.nth(2).click()
  await dialog.getByRole('switch', { name: 'Dimensions drawing' }).click()
  await save()
  await expect(photos.getByText('Dimensions', { exact: true })).toHaveCount(1)
  await expect(tiles.nth(2)).toHaveText('E2E tableEvery colourDimensions')
  expect((await photosOf(id)).map((p) => p.dimensions)).toEqual([false, false, true])

  // A variant of another product is refused by the write itself
  expect(await callAction(page, baseURL, `/products/${id}`, 'catalog/actions.ts', 'savePhoto', { id: chair, alt: '', variantId: otherVariant.id, isDimensions: false })).toContain('That option is gone.')
  expect((await photosOf(id))[0]).toEqual({ file: 'chair.svg', alt: 'The desk from the front', variant: null, dimensions: false })

  // Reordered from a tile's menu, the keyboard and touch way: the drawing moved earlier
  await photos.getByRole('button', { name: 'Move E2E table', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Move later' })).toHaveCount(0)
  await page.getByRole('menuitem', { name: 'Move earlier' }).click()
  await expect.poll(async () => (await photosOf(id)).map((p) => p.file)).toEqual(['chair.svg', 'table.svg', 'stool.svg'])
  await expect(tiles).toHaveText(['The desk from the frontEvery colour', 'E2E tableEvery colourDimensions', 'Photo 3Every colour'])
  // By keyboard alone: the menu's button takes focus, Enter opens it, Enter chooses
  await photos.getByRole('button', { name: 'Move E2E table', exact: true }).focus()
  await page.keyboard.press('Enter')
  await expect(page.getByRole('menuitem', { name: 'Move earlier' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect.poll(async () => (await photosOf(id)).map((p) => p.file)).toEqual(['table.svg', 'chair.svg', 'stool.svg'])

  // Reordered by dragging: the last photo dropped on the left half of the first goes before it; then the first, dropped on the right half of the last, goes last
  await tiles.nth(2).dragTo(tiles.nth(0), { targetPosition: { x: 6, y: 30 } })
  await expect.poll(async () => (await photosOf(id)).map((p) => p.file)).toEqual(['stool.svg', 'table.svg', 'chair.svg'])
  await expect(tiles).toHaveText(['Photo 1Every colour', 'E2E tableEvery colourDimensions', 'The desk from the frontEvery colour'])
  const lastBox = await tiles.nth(2).boundingBox()
  await tiles.nth(0).dragTo(tiles.nth(2), { targetPosition: { x: Math.round(lastBox!.width) - 6, y: 30 } })
  await expect.poll(async () => (await photosOf(id)).map((p) => p.file)).toEqual(['table.svg', 'chair.svg', 'stool.svg'])
  await expect(tiles).toHaveText(['E2E tableEvery colourDimensions', 'The desk from the frontEvery colour', 'Photo 3Every colour'])
  // The order is numbered from 0 with no gaps, whatever it was
  expect((await slideshowOf(id)).map((p) => p.position)).toEqual([0, 1, 2])

  // A move from a page that is behind (the photo to go before is gone) is refused and nothing moves; so is a box that is another product's variant
  expect(await act(page, baseURL, 'placePhoto', { id: chair, before: crypto.randomUUID() })).toContain('The photos have changed. Look again.')
  expect(await act(page, baseURL, 'placePhoto', { id: chair, before: null, box: { variantId: otherVariant.id } })).toContain('That option is gone.')
  expect(await act(page, baseURL, 'placePhoto', { id: crypto.randomUUID(), before: null })).toContain('That photo is gone.')
  expect((await photosOf(id)).map((p) => p.file)).toEqual(['table.svg', 'chair.svg', 'stool.svg'])

  // The lead photo on the grid is the first that is not the drawing
  await page.goto('/products')
  await expect(leadOnGrid(page, id)).toHaveAttribute('src', '/images/kit/chair.svg')
  await expect(leadOnGrid(page, other)).toHaveCount(0)

  // Removed, asked first: the row goes, the next one leads
  await page.goto(`/products/${id}`)
  await tiles.nth(1).click()
  await dialog.getByRole('button', { name: 'Remove' }).click()
  await dialog.getByRole('button', { name: 'Remove for good?' }).click()
  await expect(dialog).toBeHidden()
  await expect(tiles).toHaveCount(2)
  expect((await photosOf(id)).map((p) => p.file)).toEqual(['table.svg', 'stool.svg'])
  await page.goto('/products')
  await expect(leadOnGrid(page, id)).toHaveAttribute('src', '/images/kit/stool.svg')
  expect(errors).toEqual([])
})

test("a photo for each colour: the options list shows the photo the website switches to, Choose photo picks one, and it is that colour's alone", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const { id, variantIds } = await makeProduct('Colour table', ['Color'], [['Black'], ['Blue'], ['Teal']])
  const [black, blue, teal] = variantIds
  const main = await insertTiedPhoto(id, 'table', 0, 'E2E main view', null, [])
  const inBlack = await insertTiedPhoto(id, 'chair', 1, 'E2E in black', black, ['Black'])
  await insertTiedPhoto(id, 'stool', 2, 'E2E sizes', null, [], true)
  await page.goto(`/products/${id}`)
  const list = card(page, 'Options and prices').getByRole('group', { name: 'Options list' })
  const row = (name: string) => list.getByRole('row').filter({ has: page.getByRole('button', { name, exact: true }) })

  // Each colour's row: the photo it has, or none
  await expect(row('Black').getByRole('img', { name: 'The photo for Black' })).toHaveAttribute('src', '/images/kit/chair.svg')
  await expect(row('Blue').getByRole('img', { name: 'The photo for Blue' })).toHaveCount(0)
  await expect(row('Teal').getByText('No colour on file')).toBeVisible()

  // Choose photo: the product's photos but the drawing, each with what it belongs to now
  await list.getByRole('button', { name: 'Choose photo for Blue' }).click()
  const chooser = page.getByRole('dialog', { name: 'Photo for Blue' })
  await expect(chooser.getByText('The page switches to this photo when the colour is picked. The cart shows it too. A photo taken from another colour leaves that colour with none. There is no Undo here. To go back, choose the old photo again for each colour that changed.')).toBeVisible()
  await expect(chooser.getByRole('group', { name: 'Photos' }).getByRole('button')).toHaveText(['E2E main viewEvery colour', 'E2E in blackBlack'])
  await expect(chooser.getByRole('button', { name: 'No photo' })).toHaveCount(0)
  await chooser.getByRole('button', { name: 'E2E main view' }).click()
  await expect(chooser).toBeHidden()
  await expect(row('Blue').getByRole('img', { name: 'The photo for Blue' })).toHaveAttribute('src', '/images/kit/table.svg')
  expect(await slideshowOf(id)).toEqual([
    { alt: 'E2E main view', variant: blue, shows: ['Blue'], position: 0 },
    { alt: 'E2E in black', variant: black, shows: ['Black'], position: 1 },
    { alt: 'E2E sizes', variant: null, shows: [], position: 2 },
  ])

  // Black's photo given to Blue: Blue's old one goes to every colour, and Black has none. One photo a colour
  await list.getByRole('button', { name: 'Choose photo for Blue' }).click()
  await expect(chooser.getByRole('button', { name: 'E2E main view' })).toHaveAttribute('aria-pressed', 'true')
  await chooser.getByRole('button', { name: 'E2E in black' }).click()
  await expect(chooser).toBeHidden()
  expect((await slideshowOf(id)).map((p) => [p.alt, p.variant, p.shows])).toEqual([
    ['E2E main view', null, []],
    ['E2E in black', blue, ['Blue']],
    ['E2E sizes', null, []],
  ])
  await expect(row('Black').getByRole('img', { name: 'The photo for Black' })).toHaveCount(0)

  // No photo takes it away
  await list.getByRole('button', { name: 'Choose photo for Blue' }).click()
  await chooser.getByRole('button', { name: 'No photo' }).click()
  await expect(chooser).toBeHidden()
  expect((await slideshowOf(id)).map((p) => p.variant)).toEqual([null, null, null])

  // Called straight: the drawing, another product's photo and a variant that is gone are refused, and nothing is written
  const other = await makeProduct('Another colour table', ['Color'], [['Black']])
  const theirs = await insertTiedPhoto(other.id, 'chair', 0, 'E2E theirs', other.variantIds[0], ['Black'])
  const [drawing] = await database()`select id from catalog_photos where product_id = ${id} and is_dimensions`
  const set = (input: unknown) => act(page, baseURL, 'setVariantPhoto', input)
  expect(await set({ variantId: teal, photoId: drawing.id })).toContain('That photo cannot be used here.')
  expect(await set({ variantId: teal, photoId: theirs })).toContain('That photo cannot be used here.')
  expect(await set({ variantId: crypto.randomUUID(), photoId: main })).toContain('That one is gone.')
  expect(await set({ variantId: teal, photoId: inBlack })).toContain(OK)
  expect((await slideshowOf(id)).map((p) => p.variant)).toEqual([null, teal, null])
  expect((await slideshowOf(other.id)).map((p) => p.variant)).toEqual([other.variantIds[0]])
  expect(errors).toEqual([])
})

test("a shelf's photos: a box for each finish with its slideshow, a box for every colour, the drawing apart; dragged between boxes a photo changes what it belongs to", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const { id, variantIds } = await makeProduct('Shelf', ['Color'], [['Birch'], ['Oak'], ['Teal']])
  const [birch, oak, teal] = variantIds
  await database()`update catalog_products set collection_id = ${await shelfCollection()} where id = ${id}`
  await insertTiedPhoto(id, 'chair', 0, 'E2E birch front', birch, ['Birch'])
  await insertTiedPhoto(id, 'stool', 1, 'E2E oak front', oak, ['Oak'])
  await insertTiedPhoto(id, 'table', 2, 'E2E birch side', birch, ['Birch'])
  await insertTiedPhoto(id, 'chair', 3, 'E2E being made', null, [])
  await insertTiedPhoto(id, 'table', 4, 'E2E sizes', null, [], true)
  await page.goto(`/products/${id}`)
  const photos = card(page, 'Photos')
  const box = (name: string | RegExp) => photos.getByRole('region', { name })
  const tilesIn = (name: string | RegExp) => box(name).getByRole('button', { name: /^E2E / })

  // The boxes, in the variants' order, each a slideshow in the product's order
  await expect(photos.getByRole('region').getByRole('heading', { level: 4 })).toHaveText(['Birch', 'Oak', 'TealNo colour on file', 'Every colour', 'Dimensions drawing'])
  await expect(tilesIn('Birch')).toHaveText(['E2E birch front', 'E2E birch side'])
  await expect(tilesIn('Oak')).toHaveText(['E2E oak front'])
  await expect(tilesIn('Every colour')).toHaveText(['E2E being made'])
  await expect(tilesIn('Dimensions drawing')).toHaveText(['E2E sizes'])
  await expect(box(/^Teal/).getByText('No photos yet. Drag one here.')).toBeVisible()
  // A wood has no flat colour: the website's own small picture of it. A name with none on file: the pale ring
  await expect(box('Birch').getByRole('heading').locator('[data-swatch="image"]')).toHaveCount(1)
  await expect(box(/^Teal/).getByRole('heading').locator('[data-swatch="none"]')).toHaveCount(1)

  // Dragged into another box (onto its photo all the same): it belongs to that finish and shows its values, and
  // keeps its place in the product's order, so it is after Oak's own photo there. One row is written
  await tilesIn('Birch').nth(1).dragTo(tilesIn('Oak').nth(0), { targetPosition: { x: 6, y: 30 } })
  await expect(tilesIn('Oak')).toHaveText(['E2E oak front', 'E2E birch side'])
  await expect(tilesIn('Birch')).toHaveText(['E2E birch front'])
  await expect.poll(() => slideshowOf(id)).toEqual([
    { alt: 'E2E birch front', variant: birch, shows: ['Birch'], position: 0 },
    { alt: 'E2E oak front', variant: oak, shows: ['Oak'], position: 1 },
    { alt: 'E2E birch side', variant: oak, shows: ['Oak'], position: 2 },
    { alt: 'E2E being made', variant: null, shows: [], position: 3 },
    { alt: 'E2E sizes', variant: null, shows: [], position: 4 },
  ])
  // Then dragged to the front of its new box: the two trade the places Oak's photos hold, and it leads the slideshow
  await tilesIn('Oak').nth(1).dragTo(tilesIn('Oak').nth(0), { targetPosition: { x: 6, y: 30 } })
  await expect(tilesIn('Oak')).toHaveText(['E2E birch side', 'E2E oak front'])
  await expect.poll(async () => (await slideshowOf(id)).map((p) => p.alt)).toEqual(['E2E birch front', 'E2E birch side', 'E2E oak front', 'E2E being made', 'E2E sizes'])
  // The options list follows: Oak's photo is now the one that leads its slideshow
  const list = card(page, 'Options and prices').getByRole('group', { name: 'Options list' })
  await expect(list.getByRole('img', { name: 'The photo for Oak' })).toHaveAttribute('src', '/images/kit/table.svg')

  // Dragged into an empty box, and into Every colour
  await tilesIn('Every colour').nth(0).dragTo(box(/^Teal/))
  await expect(tilesIn(/^Teal/)).toHaveText(['E2E being made'])
  await expect.poll(async () => (await slideshowOf(id)).find((p) => p.alt === 'E2E being made')).toMatchObject({ variant: teal, shows: ['Teal'] })
  await tilesIn('Oak').nth(1).dragTo(box('Every colour'))
  await expect(tilesIn('Every colour')).toHaveText(['E2E oak front'])
  await expect.poll(async () => (await slideshowOf(id)).find((p) => p.alt === 'E2E oak front')).toMatchObject({ variant: null, shows: [] })

  // The same from a tile's menu: Move to another box, and earlier and later within its own
  await photos.getByRole('button', { name: 'Move E2E oak front', exact: true }).click()
  await expect(page.getByRole('menuitem')).toHaveText(['Move to Birch', 'Move to Oak', 'Move to Teal'])
  await page.getByRole('menuitem', { name: 'Move to Birch' }).click()
  await expect(tilesIn('Birch')).toHaveText(['E2E birch front', 'E2E oak front'])
  await expect.poll(async () => (await slideshowOf(id)).find((p) => p.alt === 'E2E oak front')).toMatchObject({ variant: birch, shows: ['Birch'] })
  await photos.getByRole('button', { name: 'Move E2E oak front', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Move earlier' }).click()
  await expect(tilesIn('Birch')).toHaveText(['E2E oak front', 'E2E birch front'])
  await expect.poll(async () => (await slideshowOf(id)).filter((p) => p.variant === birch).map((p) => p.alt)).toEqual(['E2E oak front', 'E2E birch front'])

  // The drawing stays apart: it has no menu, and it cannot be put in a finish's box
  await expect(photos.getByRole('button', { name: 'Move E2E sizes', exact: true })).toHaveCount(0)
  const [drawing] = await database()`select id from catalog_photos where product_id = ${id} and is_dimensions`
  expect(await act(page, baseURL, 'placePhoto', { id: drawing.id, before: null, box: { variantId: birch } })).toContain('That option is gone.')

  // Choose photo on a shelf: the photo joins that finish's slideshow, first
  await list.getByRole('button', { name: 'Choose photo for Birch' }).click()
  const chooser = page.getByRole('dialog', { name: 'Photo for Birch' })
  await expect(chooser.getByText("It becomes the first photo of this one's slideshow. The cart shows it too.")).toBeVisible()
  await expect(chooser.getByRole('button', { name: 'No photo' })).toHaveCount(0)
  await chooser.getByRole('button', { name: 'E2E being made' }).click()
  await expect(chooser).toBeHidden()
  await expect.poll(async () => (await slideshowOf(id)).filter((p) => p.variant === birch).map((p) => p.alt)).toEqual(['E2E being made', 'E2E oak front', 'E2E birch front'])

  // A variant renamed: its photos show the new value at once (the website picks a slideshow by it)
  expect(await act(page, baseURL, 'saveVariant', { id: birch, values: ['Maple'], forSale: true })).toContain(OK)
  expect((await slideshowOf(id)).filter((p) => p.variant === birch).map((p) => p.shows)).toEqual([['Maple'], ['Maple'], ['Maple']])
  expect((await slideshowOf(id)).map((p) => p.position)).toEqual([0, 1, 2, 3, 4])
  expect(errors).toEqual([])
})

test("a shelf's photos are boxed by what they show, and a move inside a box never changes it: only another box does", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  const { id, variantIds } = await makeProduct('Rack', ['Color', 'Size'], [['Birch', 'Small'], ['Birch', 'Large'], ['Oak', 'Small']])
  const [birchSmall, birchLarge, oakSmall] = variantIds
  await database()`update catalog_products set collection_id = ${await shelfCollection()} where id = ${id}`
  // Rows of each shape. The website files a photo by what it shows (option_values), tied or not: one that shows
  // the finish alone is in every Birch size's slideshow there
  await insertTiedPhoto(id, 'chair', 0, 'E2E birch alone', null, ['Birch'])
  await insertTiedPhoto(id, 'stool', 1, 'E2E being made', null, [])
  await insertTiedPhoto(id, 'table', 2, 'E2E small tied', birchSmall, ['Birch', 'Small'])
  await insertTiedPhoto(id, 'chair', 3, 'E2E small untied', null, ['birch', 'small'])
  const shown = async (alt: string) => {
    const row = (await slideshowOf(id)).find((p) => p.alt === alt)!
    return { variant: row.variant, shows: row.shows }
  }
  await page.goto(`/products/${id}`)
  const photos = card(page, 'Photos')
  const box = (name: string | RegExp) => photos.getByRole('region', { name })
  const tilesIn = (name: string | RegExp) => box(name).getByRole('button', { name: /^E2E / })

  // An untied photo that shows a variant's values is in that variant's box; one that shows a finish alone is with
  // every option, and its tile says what the website will file it by
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E small tied', 'E2E small untied'])
  await expect(tilesIn('Every option')).toHaveText(['E2E birch aloneShows Birch on the website. Another box changes that.', 'E2E being made'])
  await expect(box('Birch / Large').getByText('No photos yet. Drag one here.')).toBeVisible()
  // The options list shows the photo that leads the slideshow, tied or not
  const list = card(page, 'Options and prices').getByRole('group', { name: 'Options list' })
  await expect(list.getByRole('img', { name: 'The photo for Birch / Small' })).toHaveAttribute('src', '/images/kit/table.svg')

  // Reordered inside Every option, from the menu and by dragging: its place changes, what it shows does not
  await photos.getByRole('button', { name: 'Move E2E birch alone', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Move later' }).click()
  await expect(tilesIn('Every option')).toHaveText(['E2E being made', 'E2E birch aloneShows Birch on the website. Another box changes that.'])
  await expect.poll(async () => (await slideshowOf(id)).filter((p) => p.variant === null && p.alt !== 'E2E small untied').map((p) => p.alt)).toEqual(['E2E being made', 'E2E birch alone'])
  expect(await shown('E2E birch alone')).toEqual({ variant: null, shows: ['Birch'] })
  await tilesIn('Every option').nth(1).dragTo(tilesIn('Every option').nth(0), { targetPosition: { x: 6, y: 30 } })
  await expect(tilesIn('Every option')).toHaveText(['E2E birch aloneShows Birch on the website. Another box changes that.', 'E2E being made'])
  await expect.poll(async () => (await slideshowOf(id)).findIndex((p) => p.alt === 'E2E birch alone') < (await slideshowOf(id)).findIndex((p) => p.alt === 'E2E being made')).toBe(true)
  expect(await shown('E2E birch alone')).toEqual({ variant: null, shows: ['Birch'] })

  // Reordered inside a variant's box: the untied one stays untied and keeps its own spelling; the tied one its tie
  await tilesIn('Birch / Small').nth(1).dragTo(tilesIn('Birch / Small').nth(0), { targetPosition: { x: 6, y: 30 } })
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E small untied', 'E2E small tied'])
  await expect.poll(async () => (await slideshowOf(id)).findIndex((p) => p.alt === 'E2E small untied') < (await slideshowOf(id)).findIndex((p) => p.alt === 'E2E small tied')).toBe(true)
  expect(await shown('E2E small untied')).toEqual({ variant: null, shows: ['birch', 'small'] })
  expect(await shown('E2E small tied')).toEqual({ variant: birchSmall, shows: ['Birch', 'Small'] })
  await expect(list.getByRole('img', { name: 'The photo for Birch / Small' })).toHaveAttribute('src', '/images/kit/chair.svg')

  // Into another box: it belongs to that variant and shows its values, never none
  await tilesIn('Birch / Small').nth(1).dragTo(box('Birch / Large'))
  await expect(tilesIn('Birch / Large')).toHaveText(['E2E small tied'])
  await expect.poll(() => shown('E2E small tied')).toEqual({ variant: birchLarge, shows: ['Birch', 'Large'] })
  // Into Every option: it belongs to none and shows none, the only move that empties what a photo shows
  await tilesIn('Birch / Large').nth(0).dragTo(box('Every option'))
  await expect(tilesIn('Every option')).toHaveText(['E2E birch aloneShows Birch on the website. Another box changes that.', 'E2E being made', 'E2E small tied'])
  await expect.poll(() => shown('E2E small tied')).toEqual({ variant: null, shows: [] })
  // Out of Every option, from the menu: the finish it showed alone becomes that variant's values
  await photos.getByRole('button', { name: 'Move E2E birch alone', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Move to Oak / Small' }).click()
  await expect(tilesIn('Oak / Small')).toHaveText(['E2E birch alone'])
  await expect.poll(() => shown('E2E birch alone')).toEqual({ variant: oakSmall, shows: ['Oak', 'Small'] })
  // Nothing else was touched on the way, and the order is numbered once
  expect(await shown('E2E small untied')).toEqual({ variant: null, shows: ['birch', 'small'] })
  expect(await shown('E2E being made')).toEqual({ variant: null, shows: [] })
  expect((await slideshowOf(id)).map((p) => p.position)).toEqual([0, 1, 2, 3])

  // The photo's dialog says what its box says: Belongs to starts from what the photo shows, not from its tie to
  // nothing. Saving the alt text alone keeps that tie and the row's own spelling
  const rowOf = async (alt: string) => {
    const row = (await slideshowOf(id)).find((p) => p.alt === alt)
    return row ? { variant: row.variant, shows: row.shows } : null
  }
  await photos.getByRole('button', { name: 'E2E small untied', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Photo' })
  await expect(dialog.getByLabel('Belongs to').locator('option:checked')).toHaveText('Birch / Small')
  await dialog.getByLabel('Alt text').fill('E2E small untied, described')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => rowOf('E2E small untied, described')).toEqual({ variant: null, shows: ['birch', 'small'] })
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E small untied, described'])
  // Changed there to Every option: tied to nothing before and after, yet it now shows nothing and is in that box
  await photos.getByRole('button', { name: 'E2E small untied, described', exact: true }).click()
  await dialog.getByLabel('Belongs to').selectOption({ label: 'Every option' })
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect.poll(() => rowOf('E2E small untied, described')).toEqual({ variant: null, shows: [] })
  // where its place in the product's order puts it: it was dragged ahead of the tied one above
  await expect(tilesIn('Every option')).toHaveText(['E2E being made', 'E2E small untied, described', 'E2E small tied'])
  await expect(box('Birch / Small').getByText('No photos yet. Drag one here.')).toBeVisible()
  expect(errors).toEqual([])
})

test("every photo move on a shelf is undone from the page, and every row is then as it was: to another box and back, within a box and back, Choose photo and back", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  // As the real rack is: two photos for every option first, then one for each finish and size
  const { id, variantIds } = await makeProduct('Undo', ['Color', 'Size'], [['Birch', 'Small'], ['Birch', 'Large'], ['Oak', 'Small']])
  const [birchSmall, birchLarge, oakSmall] = variantIds
  await database()`update catalog_products set collection_id = ${await shelfCollection()} where id = ${id}`
  await insertTiedPhoto(id, 'chair', 0, 'E2E every one', null, [])
  await insertTiedPhoto(id, 'stool', 1, 'E2E every two', null, [])
  await insertTiedPhoto(id, 'table', 2, 'E2E birch small', birchSmall, ['Birch', 'Small'])
  await insertTiedPhoto(id, 'chair', 3, 'E2E birch large', birchLarge, ['Birch', 'Large'])
  await insertTiedPhoto(id, 'stool', 4, 'E2E oak small', oakSmall, ['Oak', 'Small'])
  /** Every row of the product's photos, whole: what a move and its reverse must leave as it was. */
  const rowsNow = async () =>
    (await database()`select id, position, alt, variant_id, option_values, is_dimensions, url from catalog_photos where product_id = ${id} order by id`).map((p) => ({ ...p }))
  const start = await rowsNow()
  const differing = async () => (await rowsNow()).filter((row, at) => JSON.stringify(row) !== JSON.stringify(start[at])).map((row) => row.alt)
  await page.goto(`/products/${id}`)
  const photos = card(page, 'Photos')
  const box = (name: string | RegExp) => photos.getByRole('region', { name })
  const tilesIn = (name: string | RegExp) => box(name).getByRole('button', { name: /^E2E / })
  const menu = async (photo: string, item: string) => {
    await photos.getByRole('button', { name: `Move ${photo}`, exact: true }).click()
    await page.getByRole('menuitem', { name: item, exact: true }).click()
  }

  // 1. The only photo of a box dragged to another box, and brought back from the menu. Only its own row changed
  await tilesIn('Birch / Small').nth(0).dragTo(tilesIn('Birch / Large').nth(0), { targetPosition: { x: 6, y: 30 } })
  await expect(tilesIn('Birch / Large')).toHaveText(['E2E birch small', 'E2E birch large'])
  await expect.poll(differing).toEqual(['E2E birch small'])
  await menu('E2E birch small', 'Move to Birch / Small')
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E birch small'])
  await expect.poll(differing).toEqual([])

  // 2. From the menu to Every option (it shows where its place puts it: last there), and dragged back
  await menu('E2E oak small', 'Move to Every option')
  await expect(tilesIn('Every option')).toHaveText(['E2E every one', 'E2E every two', 'E2E oak small'])
  await expect.poll(differing).toEqual(['E2E oak small'])
  await tilesIn('Every option').nth(2).dragTo(box('Oak / Small'))
  await expect(tilesIn('Oak / Small')).toHaveText(['E2E oak small'])
  await expect.poll(differing).toEqual([])
  // and the first of all the photos to a box and back: it is still the first (the Products page leads with it)
  await menu('E2E every one', 'Move to Birch / Large')
  await expect(tilesIn('Birch / Large')).toHaveText(['E2E every one', 'E2E birch large'])
  await expect.poll(differing).toEqual(['E2E every one'])
  await menu('E2E every one', 'Move to Every option')
  await expect.poll(differing).toEqual([])

  // 3. Within a box, by dragging, and back from the menu
  await tilesIn('Every option').nth(1).dragTo(tilesIn('Every option').nth(0), { targetPosition: { x: 6, y: 30 } })
  await expect(tilesIn('Every option')).toHaveText(['E2E every two', 'E2E every one'])
  await expect.poll(async () => (await differing()).sort()).toEqual(['E2E every one', 'E2E every two'])
  await menu('E2E every two', 'Move later')
  await expect(tilesIn('Every option')).toHaveText(['E2E every one', 'E2E every two'])
  await expect.poll(differing).toEqual([])

  // 4. Choose photo: Oak's photo made the first of Birch / Small's. It and the one it went before trade the places
  // that box holds. Back in two moves in the Photos card: later within the box, then to its own box
  const list = card(page, 'Options and prices').getByRole('group', { name: 'Options list' })
  await list.getByRole('button', { name: 'Choose photo for Birch / Small' }).click()
  await page.getByRole('dialog', { name: 'Photo for Birch / Small' }).getByRole('button', { name: 'E2E oak small' }).click()
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E oak small', 'E2E birch small'])
  await expect.poll(async () => (await differing()).sort()).toEqual(['E2E birch small', 'E2E oak small'])
  await menu('E2E oak small', 'Move later')
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E birch small', 'E2E oak small'])
  await menu('E2E oak small', 'Move to Oak / Small')
  await expect(tilesIn('Oak / Small')).toHaveText(['E2E oak small'])
  await expect.poll(differing).toEqual([])
  expect(await rowsNow()).toEqual(start)
  expect(errors).toEqual([])
})

test("Undo after each kind of photo move puts every row back exactly: to another box by drag and by menu, within a box, Choose photo, one grid; stored positions with gaps and values no screen can make", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  /** Every row of a product's photos, whole. */
  const rowsOf = async (productId: string) =>
    (await database()`select id, position, alt, variant_id, option_values, is_dimensions, url from catalog_photos where product_id = ${productId} order by id`).map((p) => ({ ...p }))
  const menu = async (photo: string, item: string) => {
    await card(page, 'Photos').getByRole('button', { name: `Move ${photo}`, exact: true }).click()
    await page.getByRole('menuitem', { name: item, exact: true }).click()
  }

  // A shelf (a box for each). Positions with gaps, as old rows have them; a finish alone (the website files it in
  // every Birch size) and an untied photo in its own spelling, which no screen can make
  const { id, variantIds } = await makeProduct('Undo press', ['Color', 'Size'], [['Birch', 'Small'], ['Birch', 'Large'], ['Oak', 'Small']])
  const [birchSmall, birchLarge, oakSmall] = variantIds
  await database()`update catalog_products set collection_id = ${await shelfCollection()} where id = ${id}`
  await insertTiedPhoto(id, 'chair', 0, 'E2E every one', null, [])
  await insertTiedPhoto(id, 'stool', 2, 'E2E every two', null, [])
  await insertTiedPhoto(id, 'table', 5, 'E2E birch small', birchSmall, ['Birch', 'Small'])
  await insertTiedPhoto(id, 'chair', 7, 'E2E birch large', birchLarge, ['Birch', 'Large'])
  await insertTiedPhoto(id, 'stool', 8, 'E2E oak small', oakSmall, ['Oak', 'Small'])
  const alone = await insertTiedPhoto(id, 'table', 11, 'E2E finish alone', null, ['birch'])
  const untied = await insertTiedPhoto(id, 'chair', 12, 'E2E untied small', null, [' birch', 'SMALL'])
  const drawing = await insertTiedPhoto(id, 'stool', 14, 'E2E drawing', null, [], true)
  const start = await rowsOf(id)
  const changed = async () => JSON.stringify(await rowsOf(id)) !== JSON.stringify(start)
  await page.goto(`/products/${id}`)
  const photos = card(page, 'Photos')
  const box = (name: string | RegExp) => photos.getByRole('region', { name })
  const tilesIn = (name: string | RegExp) => box(name).getByRole('button', { name: /^E2E / })
  /** Presses Undo in a card, and every row of the product is then as it was at the start. */
  const undo = async (within: Locator = photos) => {
    await within.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(changed).toBe(false)
    expect(await rowsOf(id)).toEqual(start)
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)
  }
  await expect(tilesIn('Every option')).toHaveText(['E2E every one', 'E2E every two', /^E2E finish alone/])
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E birch small', 'E2E untied small'])
  await expect(photos.getByRole('button', { name: 'Undo', exact: true })).toHaveCount(0)

  // 1. Dragged to another box: the finish alone becomes Birch / Large's, and the line says where it sits there
  await tilesIn('Every option').nth(2).dragTo(box('Birch / Large'))
  await expect(tilesIn('Birch / Large')).toHaveText(['E2E birch large', 'E2E finish alone'])
  await expect(photos.getByRole('status')).toContainText('Moved E2E finish alone to Birch / Large. It is last there.')
  await expect.poll(async () => (await database()`select variant_id, option_values from catalog_photos where id = ${alone}`)[0]).toEqual({ variant_id: birchLarge, option_values: ['Birch', 'Large'] })
  // Undo gives back what no screen can: tied to nothing, showing the finish alone in its own spelling, and every stored position with its gap
  await undo()
  await expect(tilesIn('Every option').nth(2)).toContainText('Shows birch on the website')

  // 2. Moved to another box from the menu: the untied photo goes to Every option and shows nothing
  await menu('E2E untied small', 'Move to Every option')
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E birch small'])
  await expect.poll(async () => (await database()`select option_values from catalog_photos where id = ${untied}`)[0].option_values).toEqual([])
  await undo()
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E birch small', 'E2E untied small'])

  // 3. Within a box, by dragging
  await tilesIn('Every option').nth(1).dragTo(tilesIn('Every option').nth(0), { targetPosition: { x: 6, y: 30 } })
  await expect(tilesIn('Every option')).toHaveText(['E2E every two', 'E2E every one', /^E2E finish alone/])
  await expect(photos.getByRole('status')).toContainText('Moved E2E every two.')
  await undo()
  await expect(tilesIn('Every option')).toHaveText(['E2E every one', 'E2E every two', /^E2E finish alone/])

  // 4. Within a box, from the menu: to the front, and later
  await menu('E2E finish alone', 'Move to the front')
  await expect(tilesIn('Every option')).toHaveText([/^E2E finish alone/, 'E2E every one', 'E2E every two'])
  await undo()
  await menu('E2E birch small', 'Move later')
  await expect(tilesIn('Birch / Small')).toHaveText(['E2E untied small', 'E2E birch small'])
  await undo()

  // 5. Choose photo, with a photo from EARLIER than the slideshow's first: two moves by hand would not put this
  // back, one press does. Undo is in the card the choice was made in
  const options = card(page, 'Options and prices')
  await options.getByRole('group', { name: 'Options list' }).getByRole('button', { name: 'Choose photo for Oak / Small' }).click()
  await page.getByRole('dialog', { name: 'Photo for Oak / Small' }).getByRole('button', { name: 'E2E every one' }).click()
  await expect(tilesIn('Oak / Small')).toHaveText(['E2E every one', 'E2E oak small'])
  await expect(options.getByRole('status')).toContainText('E2E every one is now first for Oak / Small.')
  await undo(options)
  await expect(tilesIn('Oak / Small')).toHaveText(['E2E oak small'])

  // 6. The photos changed behind the page since the move: Undo is refused in plain words and writes nothing
  // The move's answer carries the page's fresh photos behind it: wait for all of it, so the page holds what the move
  // left and not what is about to be changed under it (it would rightly stop offering Undo if it saw that)
  const saved = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().includes(`/products/${id}`))
  await menu('E2E birch large', 'Move to Every option')
  await (await saved).finished()
  await expect(photos.getByRole('button', { name: 'Undo', exact: true })).toBeVisible()
  await database()`update catalog_photos set position = position + 100 where id = ${drawing}`
  const behind = await rowsOf(id)
  await photos.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(page.getByText('That photo has moved since. Put it back by hand.')).toBeVisible()
  expect(await rowsOf(id)).toEqual(behind)

  // 7. One grid (a table): by dragging and from the menu, its stored positions with gaps too
  const grid = await makeProduct('Undo grid', ['Color'], [['Black'], ['Blue']])
  await insertTiedPhoto(grid.id, 'chair', 1, 'E2E g one', null, [])
  await insertTiedPhoto(grid.id, 'stool', 4, 'E2E g two', grid.variantIds[0], ['Black'])
  await insertTiedPhoto(grid.id, 'table', 9, 'E2E g three', null, [])
  const gridStart = await rowsOf(grid.id)
  await page.goto(`/products/${grid.id}`)
  const tiles = photos.getByRole('button', { name: /^E2E g / })
  const undoGrid = async () => {
    await photos.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(async () => JSON.stringify(await rowsOf(grid.id)) === JSON.stringify(gridStart)).toBe(true)
    await expect(tiles).toHaveText([/^E2E g one/, /^E2E g two/, /^E2E g three/])
  }
  await tiles.nth(2).dragTo(tiles.nth(0), { targetPosition: { x: 6, y: 30 } })
  await expect(tiles).toHaveText([/^E2E g three/, /^E2E g one/, /^E2E g two/])
  await expect.poll(async () => JSON.stringify(await rowsOf(grid.id)) === JSON.stringify(gridStart)).toBe(false)
  await undoGrid()
  await menu('E2E g one', 'Move later')
  await expect(tiles).toHaveText([/^E2E g two/, /^E2E g one/, /^E2E g three/])
  await undoGrid()
  expect(errors).toEqual([])
})

test("Undo writes what a photo showed only when it could have been there: a value that is not the product's, another product's variant and the drawing are refused, and nothing is written", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id, variantIds } = await makeProduct('Undo guard', ['Color', 'Size'], [['Birch', 'Small'], ['Oak', 'Large']])
  const other = await makeProduct('Undo guard other', ['Color'], [['Black']])
  const a = await insertTiedPhoto(id, 'chair', 0, 'E2E a', variantIds[0], ['Birch', 'Small'])
  const b = await insertTiedPhoto(id, 'stool', 1, 'E2E b', null, [], true)
  const rows = [{ id: a, left: 0, was: 0 }, { id: b, left: 1, was: 1 }]
  const left = { variantId: variantIds[0], optionValues: ['Birch', 'Small'] }
  const stored = async () => (await database()`select id, position, variant_id, option_values from catalog_photos where product_id = ${id} order by id`).map((p) => ({ ...p }))
  const start = await stored()
  const send = (undo: unknown) => act(page, baseURL, 'undoPhotoMove', undo)
  // text of the browser's own, a third value, a variant of another product: That option is gone.
  expect(await send({ id: a, rows, left, was: { variantId: null, optionValues: ['Anything'] } })).toContain('That option is gone.')
  expect(await send({ id: a, rows, left, was: { variantId: null, optionValues: ['Birch', 'Small', 'Oak'] } })).toContain('That option is gone.')
  expect(await send({ id: a, rows, left, was: { variantId: other.variantIds[0], optionValues: [] } })).toContain('That option is gone.')
  // the drawing is given nothing
  expect(await send({ id: b, rows, left: { variantId: null, optionValues: [] }, was: { variantId: variantIds[1], optionValues: ['Oak', 'Large'] } })).toContain('That option is gone.')
  // not as the move left them: a photo missing from what is sent, one sent twice, a position that is not the stored one, a tie that is not the stored one
  expect(await send({ id: a, rows: [rows[0]], left, was: { variantId: null, optionValues: [] } })).toContain('That photo has moved since.')
  expect(await send({ id: a, rows: [rows[0], rows[0]], left, was: { variantId: null, optionValues: [] } })).toContain('That photo has moved since.')
  expect(await send({ id: a, rows: [{ id: a, left: 3, was: 0 }, rows[1]], left, was: { variantId: null, optionValues: [] } })).toContain('That photo has moved since.')
  expect(await send({ id: a, rows, left: { variantId: null, optionValues: ['Birch', 'Small'] }, was: { variantId: null, optionValues: [] } })).toContain('That photo has moved since.')
  // two photos put back at one place: refused, though everything else is as the move left it (gaps are fine: the last call below)
  expect(await send({ id: a, rows: [{ id: a, left: 0, was: 4 }, { id: b, left: 1, was: 4 }], left, was: left })).toContain('That photo has moved since.')
  expect(await stored()).toEqual(start)
  // and what could have been there is written: a value of the product's own alone, in the spelling sent, at the positions sent
  expect(await send({ id: a, rows: [{ id: a, left: 0, was: 6 }, { id: b, left: 1, was: 2 }], left, was: { variantId: null, optionValues: [' oak'] } })).toContain(OK)
  expect(await stored()).toEqual(start.map((row) => (row.id === a ? { ...row, position: 6, variant_id: null, option_values: [' oak'] } : { ...row, position: 2 })))
})

test("the database moves a photo by placePhotoIn's own rule: sixty moves of every kind, the rows equal to the page's each time", async () => {
  const { id, variantIds } = await makeProduct('moves', ['Color', 'Size'], [['Birch', 'Small'], ['Birch', 'Large'], ['Oak', 'Small']])
  const [birchSmall, birchLarge, oakSmall] = variantIds
  const variants = [
    { id: birchSmall, optionValues: ['Birch', 'Small'] },
    { id: birchLarge, optionValues: ['Birch', 'Large'] },
    { id: oakSmall, optionValues: ['Oak', 'Small'] },
  ]
  // Rows of every shape, at places with gaps and a tie as old rows may have: tied and showing its variant, untied
  // and showing a variant, untied and showing a finish alone, showing nothing, tied and showing nothing, tied to
  // one variant and showing another, showing values no variant has, and the drawing
  const shapes: [number, string | null, string[], boolean][] = [
    [0, null, [], false],
    [3, birchSmall, ['Birch', 'Small'], false],
    [3, null, [' birch', 'SMALL'], false],
    [5, null, ['Birch'], false],
    [9, oakSmall, [], false],
    [10, oakSmall, ['Birch', 'Large'], false],
    [11, null, [], true],
    [12, null, ['Cherry', 'Small'], false],
    [12, birchLarge, ['Birch', 'Large'], false],
  ]
  for (const [position, variantId, shows, isDimensions] of shapes) await insertTiedPhoto(id, 'chair', position, `E2E ${position}`, variantId, shows, isDimensions)
  const stored = async (): Promise<ProductPhoto[]> =>
    (await database()`select id, url, alt, position, is_dimensions, variant_id, option_values from catalog_photos where product_id = ${id} order by position, id`).map((p, at) => ({
      id: String(p.id),
      url: String(p.url),
      alt: String(p.alt),
      // the page is handed the photos in order; a move numbers them again from 0
      position: at,
      isDimensions: Boolean(p.is_dimensions),
      variantId: p.variant_id === null ? null : String(p.variant_id),
      optionValues: p.option_values as string[],
    }))
  const told = (photos: readonly ProductPhoto[]) => photos.map((p) => ({ id: p.id, variantId: p.variantId, optionValues: p.optionValues }))
  // The same sixty every run: a failure names its move
  let seed = 20261217
  const pick = <T>(list: readonly T[]): T => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return list[seed % list.length]
  }
  const boxes: PhotoPlace['box'][] = [undefined, { variantId: null }, { variantId: null }, { variantId: birchSmall }, { variantId: birchLarge }, { variantId: oakSmall }]
  let model = await stored()
  let kept = 0
  let boxed = 0
  let refused = 0
  for (let move = 0; move < 60; move++) {
    const me = pick(model)
    const box = pick(boxes)
    // with a box: no place (it keeps its own), last of the box, or before any photo (one of another box is refused)
    const before = pick(box === undefined ? [null, ...model.map((p) => p.id)] : [undefined, undefined, undefined, null, null, ...model.map((p) => p.id)])
    const place: PhotoPlace = { ...(before === undefined ? {} : { before }), ...(box === undefined ? {} : { box }) }
    const said = `move ${move}: ${JSON.stringify(place)}`
    const [, [answer]] = (await send([lockProductOfPhoto(me.id), placePhotoRow({ id: me.id, ...place })])) as Record<string, unknown>[][]
    const after = await stored()
    const expected = placePhotoIn(model, me.id, place, variants)
    // The drawing is in no box (the page offers no such move): refused, nothing written
    if (me.isDimensions && box !== undefined) {
      expect({ found: Number(answer.found), written: Number(answer.written) }, said).toEqual({ found: 0, written: 0 })
      expect(expected, said).toBeNull()
      expect(told(after), said).toEqual(told(model))
      continue
    }
    expect(Number(answer.found), said).toBe(1)
    expect(Number(answer.placed), said).toBe(expected === null ? 0 : 1)
    expect(told(after), said).toEqual(told(expected ?? model))
    const mine = (photos: readonly ProductPhoto[]) => photos.find((p) => p.id === me.id)!
    if (expected === null) refused++
    else if (JSON.stringify(told([mine(after)])) === JSON.stringify(told([mine(model)]))) kept++
    else boxed++
    model = after
  }
  // all three happen among the sixty: moves that keep what the photo shows, moves that change its box, and
  // moves refused because the photo to go before is not one of that box's
  expect(kept).toBeGreaterThan(5)
  expect(boxed).toBeGreaterThan(5)
  expect(refused).toBeGreaterThan(5)
  // and the order is numbered once, with no gap and no tie
  expect((await database()`select position from catalog_photos where product_id = ${id} order by position, id`).map((p) => p.position)).toEqual(shapes.map((_, at) => at))
})

test('two photo moves at once, both held at the lock: both land, one after the other, and the order is still numbered once', async ({ page, context, baseURL }) => {
  test.setTimeout(HELD_TEST_MS)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id, variantIds } = await makeProduct('two moves at once', ['Color'], [['Birch'], ['Oak']])
  const a = await insertTiedPhoto(id, 'chair', 0, 'E2E a', variantIds[0], ['Birch'])
  await insertTiedPhoto(id, 'stool', 1, 'E2E b', variantIds[0], ['Birch'])
  await insertTiedPhoto(id, 'table', 2, 'E2E c', null, [])
  const d = await insertTiedPhoto(id, 'chair', 3, 'E2E d', null, [])
  const before = await slideshowOf(id)
  // As two tabs would: one drags d to the front, the other drags a into Oak's box. Neither lands while the row is held
  const answers = await whileRowLocked(
    'catalog_products',
    id,
    () => Promise.all([act(page, baseURL, 'placePhoto', { id: d, before: a }), act(page, baseURL, 'placePhoto', { id: a, before: null, box: { variantId: variantIds[1] } })]),
    async (settled) => {
      expect(settled()).toBe(false)
      expect(await slideshowOf(id)).toEqual(before)
    },
    2,
  )
  expect(answers.filter((answer) => answer.includes(OK))).toHaveLength(2)
  const after = await slideshowOf(id)
  // Every photo once, numbered 0 to 3 with no gap and no tie, whichever ran first
  expect(after.map((p) => p.position)).toEqual([0, 1, 2, 3])
  expect(after.map((p) => p.alt).sort()).toEqual(['E2E a', 'E2E b', 'E2E c', 'E2E d'])
  // a is Oak's and shows Oak, where it was in the order (a move into a box with no other photo changes no place).
  // d went just before a. Whichever ran first the rows are the same: neither move was lost or half done
  expect(after.find((p) => p.alt === 'E2E a')).toMatchObject({ variant: variantIds[1], shows: ['Oak'], position: 1 })
  expect(after.map((p) => p.alt)).toEqual(['E2E d', 'E2E a', 'E2E b', 'E2E c'])
})

test('the upload token route: refused to a creator and to nobody signed in, and for a pathname that is not a product\'s', async ({ page, context, baseURL }) => {
  const ask = (pathname: string) => ({ data: { type: 'blob.generate-client-token', payload: { pathname, clientPayload: null, multipart: false } }, maxRedirects: 0 })
  expect((await page.request.post('/api/catalog/upload', ask('catalog/x/a.jpg'))).status()).toBe(401)
  await context.addCookies([await sessionCookie(creator, baseURL)])
  expect((await page.request.post('/api/catalog/upload', ask('catalog/x/a.jpg'))).status()).toBe(403)
  await context.clearCookies()
  await context.addCookies([await sessionCookie(admin, baseURL)])
  for (const pathname of ['catalog/shopify/the-chuck/a.jpg', `catalog/${crypto.randomUUID()}/a.jpg`, 'a.jpg', 'catalog/../a.jpg']) {
    const refused = await page.request.post('/api/catalog/upload', ask(pathname))
    expect(refused.status()).toBe(400)
    expect(await refused.json()).toEqual({ error: 'That upload is not allowed.' })
  }
})

// The run has no photo store, whatever .env.local holds (scripts/e2eEnv.ts): the Photos card and the token route
// say so, and nothing reaches the store. The connected card is PhotosCard's unit test.
test('with no photo store: the Photos card says so and Add photos is off; the token route answers 503 for an upload it would allow', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  await page.goto('/products')
  const id = await addProduct(page, `${PREFIX}Storeless desk`, null)
  const photos = card(page, 'Photos')
  await expect(photos.getByText('Photo storage is not connected yet.')).toBeVisible()
  await expect(photos.getByRole('button', { name: 'Add photos' })).toBeDisabled()
  const asked = await page.request.post('/api/catalog/upload', { data: { type: 'blob.generate-client-token', payload: { pathname: `catalog/${id}/desk.jpg`, clientPayload: null, multipart: false } }, maxRedirects: 0 })
  expect(asked.status()).toBe(503)
  expect(await asked.json()).toEqual({ error: 'Photo storage is not connected yet.' })
})

test("the Products grid asks Next's optimizer for a store photo at a tile's width, never the original from the store", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/products')
  const id = await addProduct(page, `${PREFIX}Optimized desk`, null)
  // An invented photo row, as the import leaves one: a 4.8 MB PNG in the store, its host the run's invented one
  const original = `https://${E2E_PHOTO_HOST}/catalog/${id}/1-desk.png`
  await database()`insert into catalog_photos (id, product_id, position, url, pathname, alt, width, height, content_type, bytes)
    values (${crypto.randomUUID()}, ${id}, 0, ${original}, ${`catalog/${id}/1-desk.png`}, '', 2140, 2700, 'image/png', 4800000)`
  const toStore: string[] = []
  const optimized: URL[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.hostname === E2E_PHOTO_HOST) toStore.push(url.pathname)
    if (url.pathname === '/_next/image') optimized.push(url)
  })
  // The optimizer's answer is the spec's own picture: the server never fetches the invented host
  await page.route((url) => url.pathname === '/_next/image', (route) => route.fulfill({ path: 'public/images/kit/table.svg', contentType: 'image/svg+xml' }))
  await page.goto('/products')
  const lead = leadOnGrid(page, id)
  await expect(lead).toHaveAttribute('src', /^\/_next\/image\?url=[^&]+&w=\d+&q=75$/)
  expect(new URL((await lead.getAttribute('src'))!, baseURL).searchParams.get('url')).toBe(original)
  await expect(lead).toHaveAttribute('sizes', '16rem')
  await lead.scrollIntoViewIfNeeded()
  await expect.poll(() => lead.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  // The browser picked one width from the srcset for a 13rem tile (16rem drawn at most) at this page's density
  const asked = optimized.filter((url) => url.searchParams.get('url') === original)
  expect(asked.length).toBeGreaterThan(0)
  const ratio = await page.evaluate(() => window.devicePixelRatio)
  for (const url of asked) expect(Number(url.searchParams.get('w'))).toBeLessThanOrEqual(ratio <= 1 ? 384 : 828)
  expect(toStore).toEqual([])
  expect(errors).toEqual([])
})

// The repo backup (public/photo-backup/, PHOTO_BACKUP; the run has it off) is served to signed-in people only,
// like every path but sign-in: signed out, the file and the optimizer's copy of it are both refused
test('a repo backup photo: signed out it is refused, file and optimizer alike; signed in it is served as it is', async ({ page, context, baseURL }) => {
  const manifest = JSON.parse(readFileSync('src/catalog/photoBackup.json', 'utf8')) as Record<string, { path: string; bytes: number }>
  const [entry] = Object.values(manifest)
  const signedOut = await page.request.get(entry.path, { maxRedirects: 0 })
  expect(signedOut.status()).toBe(307)
  expect(signedOut.headers()['location']).toContain('/login')
  const optimized = await page.request.get(`/_next/image?url=${encodeURIComponent(entry.path)}&w=640&q=75`, { maxRedirects: 0 })
  expect(optimized.status()).not.toBe(200)
  expect(optimized.headers()['content-type'] ?? '').not.toMatch(/^image\//)
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const signedIn = await page.request.get(entry.path, { maxRedirects: 0 })
  expect(signedIn.status()).toBe(200)
  expect(signedIn.headers()['content-type']).toMatch(/^image\/(jpeg|png)$/)
  expect((await signedIn.body()).length).toBe(entry.bytes)
})
