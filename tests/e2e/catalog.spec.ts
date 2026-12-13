import { expect, test, type Page } from '@playwright/test'
import { deleteCollectionsNamed, deleteProductsNamed, e2eDatabase as database } from './database'
import { callAction } from './orders'
import { sessionCookie } from './session'
import { admin, creator } from './users'

// Every product this spec makes is titled "E2E catalog: …", and so is every collection, whose handle (made from
// its title) starts "e2e-catalog-". The UI makes them all; they are deleted after each test, pass or fail, products
// first (a collection still holding one cannot go), straight from the tests' own database.
const PREFIX = 'E2E catalog: '
const HANDLE_PREFIX = 'e2e-catalog-'
async function cleanUp() {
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
