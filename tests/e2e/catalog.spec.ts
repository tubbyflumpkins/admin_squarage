import { expect, test, type Page } from '@playwright/test'
import { sql } from 'drizzle-orm'
import { sameValues } from '@/catalog/rules'
import { sameValuesSql } from '@/catalog/statements'
import { deleteCollectionsNamed, deleteProductsNamed, e2eDatabase as database } from './database'
import { callAction, letGoOfHeldRows, send, whileRowLocked } from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Every product this spec makes is titled "E2E catalog: …", and so is every collection, whose handle (made from
// its title) starts "e2e-catalog-". The UI makes them all; they are deleted after each test, pass or fail, products
// first (a collection still holding one cannot go), straight from the tests' own database.
const PREFIX = 'E2E catalog: '
const HANDLE_PREFIX = 'e2e-catalog-'
async function cleanUp() {
  // a held product row left by a test cut off by its time limit would make the delete wait
  await letGoOfHeldRows()
  await deleteProductsNamed(PREFIX)
  await deleteCollectionsNamed(PREFIX, HANDLE_PREFIX)
}

test.beforeAll(cleanUp)
test.afterEach(cleanUp)

/** The page's errors, collected while it runs, so a test can say there were none. */
function errorsOf(page: Page): string[] {
  const errors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text())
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

async function addProduct(page: Page, title: string, collection: string | null): Promise<string> {
  await page.getByRole('button', { name: 'Add product' }).click()
  const dialog = page.getByRole('dialog', { name: 'New product' })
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
  await expect(page.getByRole('link', { name: renamed }).first()).toHaveAccessibleDescription('$0')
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
    values (${photo}, ${id}, '/e2e-catalog.png', 'e2e-catalog.png', 10, 10, 'image/png', 100, ${black.id})`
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
