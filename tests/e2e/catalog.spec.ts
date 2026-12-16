import { readFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { lineTitle, sameValues } from '@/catalog/rules'
import { sameValuesSql } from '@/catalog/statements'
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
  await page.goto('/products?collection=e2e-catalog-lamps')
  const card = page.getByRole('link', { name: renamed }).filter({ has: page.getByText('Off the website') })
  await expect(page.getByRole('link', { name: renamed })).toHaveCount(2)
  await expect(card).toHaveCount(1)
  await page.goto(`/products/${id}`)
  await onWebsite.click()
  await expect(onWebsite).toHaveAttribute('aria-checked', 'false')
  await expect.poll(async () => (await database()`select on_website from catalog_products where id = ${id}`)[0].on_website).toBe(false)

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

test("an admin: a product's options and prices, its variants added, repriced, moved and removed, never the last", async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const errors = errorsOf(page)
  await page.goto('/products')
  const id = await addProduct(page, `${PREFIX}Bench`, null)
  const prices = card(page, 'Options and prices')

  // A new product: no options, one variant at $0, named Default; nothing to add until it has an option
  await expect(prices.getByText('Default', { exact: true })).toBeVisible()
  await expect(prices.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0)

  // The option Color: the one there is gets what it is for the ones you have
  await prices.getByRole('button', { name: 'Edit', exact: true }).click()
  const options = page.getByRole('dialog', { name: 'Options' })
  await options.getByRole('button', { name: 'Add an option' }).click()
  await options.getByLabel('Option 1').fill('Color')
  await options.getByLabel('What is it for the ones you have?').fill('Natural')
  await options.getByRole('button', { name: 'Save' }).click()
  await expect(options).toBeHidden()
  await expect(prices.getByText('Natural', { exact: true })).toBeVisible()
  expect(await database()`select option_names from catalog_products where id = ${id}`).toEqual([{ option_names: ['Color'] }])
  expect(await variantsOf(id)).toEqual([{ values: ['Natural'], price: 0, weight: null, forSale: true }])

  // Its price and weight
  const variant = (title: string) => page.getByRole('dialog', { name: title })
  await prices.getByRole('button', { name: 'Natural', exact: true }).click()
  await variant('Natural').getByLabel('Price').fill('450')
  await variant('Natural').getByLabel('Weight').fill('30')
  await variant('Natural').getByRole('button', { name: 'Save' }).click()
  await expect(variant('Natural')).toBeHidden()
  await expect(prices.getByText('$450', { exact: true })).toBeVisible()
  await expect(prices.getByText('30 lb', { exact: true })).toBeVisible()

  // Added: it starts from the last one's price and weight
  const add = async (color: string, opts: { forSale?: boolean } = {}) => {
    await prices.getByRole('button', { name: 'Add', exact: true }).click()
    const dialog = variant('New variant')
    await expect(dialog.getByLabel('Price')).toHaveValue('$450')
    await expect(dialog.getByLabel('Weight')).toHaveValue('30')
    await dialog.getByLabel('Color').fill(color)
    if (opts.forSale === false) await dialog.getByRole('switch', { name: 'For sale' }).click()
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
  await expect(prices.getByText('Not for sale', { exact: true })).toHaveCount(1)
  expect(await variantsOf(id)).toEqual([
    { values: ['Natural'], price: 45000, weight: 30, forSale: true },
    { values: ['Black'], price: 45000, weight: 30, forSale: true },
    { values: ['Walnut'], price: 45000, weight: 30, forSale: false },
  ])

  // Repriced
  await prices.getByRole('button', { name: 'Black', exact: true }).click()
  await variant('Black').getByLabel('Price').fill('500')
  await variant('Black').getByRole('button', { name: 'Save' }).click()
  await expect(variant('Black')).toBeHidden()
  await expect(prices.getByText('$500', { exact: true })).toBeVisible()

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
  await prices.getByRole('button', { name: 'Black', exact: true }).click()
  await variant('Black').getByRole('button', { name: 'Remove' }).click()
  await variant('Black').getByRole('button', { name: 'Remove for good?' }).click()
  await expect(variant('Black')).toBeHidden()
  await expect(prices.getByText('Black', { exact: true })).toHaveCount(0)
  expect(await database()`select variant_id from catalog_photos where id = ${photo}`).toEqual([{ variant_id: null }])

  // Removing the option would make the two the same: refused
  await prices.getByRole('button', { name: 'Edit', exact: true }).click()
  await options.getByRole('button', { name: 'Remove Color' }).click()
  await options.getByRole('button', { name: 'Remove for good?' }).click()
  await expect(options.getByText('Two of them would be the same. Remove one first.')).toBeVisible()
  await options.getByRole('button', { name: 'Cancel' }).click()
  await expect(options).toBeHidden()

  // One removed; the last cannot be
  await prices.getByRole('button', { name: 'Natural', exact: true }).click()
  await variant('Natural').getByRole('button', { name: 'Remove' }).click()
  await variant('Natural').getByRole('button', { name: 'Remove for good?' }).click()
  await expect(variant('Natural')).toBeHidden()
  await expect(prices.getByRole('button', { name: 'Variant actions: Walnut' })).toHaveCount(0)
  await prices.getByRole('button', { name: 'Walnut', exact: true }).click()
  await variant('Walnut').getByRole('button', { name: 'Remove' }).click()
  await variant('Walnut').getByRole('button', { name: 'Remove for good?' }).click()
  await expect(variant('Walnut').getByText('A product needs at least one.')).toBeVisible()
  await variant('Walnut').getByRole('button', { name: 'Cancel' }).click()
  await expect(variant('Walnut')).toBeHidden()
  expect(await variantsOf(id)).toEqual([{ values: ['Walnut'], price: 45000, weight: 30, forSale: false }])

  // With one left, the option can go: its value goes with it
  await prices.getByRole('button', { name: 'Edit', exact: true }).click()
  await options.getByRole('button', { name: 'Remove Color' }).click()
  await options.getByRole('button', { name: 'Remove for good?' }).click()
  await expect(options).toBeHidden()
  await expect(prices.getByText('Default', { exact: true })).toBeVisible()
  expect(await database()`select option_names from catalog_products where id = ${id}`).toEqual([{ option_names: [] }])
  expect(await variantsOf(id)).toEqual([{ values: [], price: 45000, weight: 30, forSale: false }])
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
/** The lead photo the Products grid shows for this product. */
const leadOnGrid = (page: Page, productId: string) => page.locator(`a[href="/products/${productId}"] img`)

test("an admin: a product's photos described, tied to an option, the dimensions drawing moved from one to another, reordered, removed; the lead photo on the grid", async ({ page, context, baseURL }) => {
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

  // In their order, each named by its alt text or its place, its option quiet under it
  await page.goto(`/products/${id}`)
  const photos = card(page, 'Photos')
  const tiles = photos.getByRole('button', { name: /^(E2E chair|E2E table|The desk from the front|Photo \d)$/ })
  await expect(tiles).toHaveText(['E2E chairEvery option', 'Photo 2Every option', 'E2E tableEvery option'])
  const dialog = page.getByRole('dialog', { name: 'Photo' })
  const save = async () => {
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()
  }

  // Alt text
  await tiles.nth(0).click()
  await expect(dialog.getByRole('button', { name: 'Move earlier' })).toBeDisabled()
  await dialog.getByLabel('Alt text').fill('The desk from the front')
  await save()
  await expect(tiles.nth(0)).toHaveText('The desk from the frontEvery option')

  // Tied to one option
  await tiles.nth(1).click()
  await dialog.getByLabel('Belongs to').selectOption({ label: 'Black' })
  await save()
  await expect(tiles.nth(1)).toHaveText('Photo 2Black')
  expect((await photosOf(id))[1]).toEqual({ file: 'stool.svg', alt: '', variant: black.id, dimensions: false })

  // The dimensions drawing belongs to every option: switched on, Belongs to goes back and waits
  await tiles.nth(1).click()
  await dialog.getByRole('switch', { name: 'Dimensions drawing' }).click()
  await expect(dialog.getByLabel('Belongs to')).toBeDisabled()
  await expect(dialog.getByLabel('Belongs to').locator('option:checked')).toHaveText('Every option')
  await save()
  await expect(tiles.nth(1)).toHaveText('Photo 2DimensionsEvery option')
  expect((await photosOf(id))[1]).toEqual({ file: 'stool.svg', alt: '', variant: null, dimensions: true })

  // Made the drawing on another photo, it leaves the first: one per product
  await tiles.nth(2).click()
  await dialog.getByRole('switch', { name: 'Dimensions drawing' }).click()
  await save()
  await expect(photos.getByText('Dimensions', { exact: true })).toHaveCount(1)
  await expect(tiles.nth(2)).toHaveText('E2E tableDimensionsEvery option')
  expect((await photosOf(id)).map((p) => p.dimensions)).toEqual([false, false, true])

  // A variant of another product is refused by the write itself
  expect(await callAction(page, baseURL, `/products/${id}`, 'catalog/actions.ts', 'savePhoto', { id: chair, alt: '', variantId: otherVariant.id, isDimensions: false })).toContain('That option is gone.')
  expect((await photosOf(id))[0]).toEqual({ file: 'chair.svg', alt: 'The desk from the front', variant: null, dimensions: false })

  // Reordered: the drawing moved earlier, then the chair moved later; the dialog stays open while it moves
  await tiles.nth(2).click()
  await dialog.getByRole('button', { name: 'Move earlier' }).click()
  await expect.poll(async () => (await photosOf(id)).map((p) => p.file)).toEqual(['chair.svg', 'table.svg', 'stool.svg'])
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(dialog).toBeHidden()
  await tiles.nth(0).click()
  await expect(dialog.getByRole('button', { name: 'Move earlier' })).toBeDisabled()
  await dialog.getByRole('button', { name: 'Move later' }).click()
  await expect.poll(async () => (await photosOf(id)).map((p) => p.file)).toEqual(['table.svg', 'chair.svg', 'stool.svg'])
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(tiles).toHaveText(['E2E tableDimensionsEvery option', 'The desk from the frontEvery option', 'Photo 3Every option'])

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
