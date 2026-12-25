import { expect, test, type Page } from '@playwright/test'
import { guardedProductOf, planFill, statementsFor, type FillRows } from '../../scripts/fillShipping'
import { fillDatabase } from '../../scripts/fillShippingDatabase'
import { deleteProductsNamed, e2eDatabase as database, e2eDatabaseAddress } from './database'
import { sessionCookie } from './session'
import { admin } from './users'

// The Shipping card on a product's page, the marker and count line on the Products list, and the three cards of
// Settings' Shipping section. Every product this spec makes is titled "E2E shipping-setup: …" and is deleted
// after each test, pass or fail. The three shipping settings of the tests' database are put back as they were
// found (the row removed if there was none). The address typed is made up.
const PREFIX = 'E2E shipping-setup: '
const KEYS = ['ship_from', 'local_delivery', 'shipping_handling']

let kept: { key: string; value: string }[] = []
test.beforeAll(async () => {
  await deleteProductsNamed(PREFIX)
  kept = (await database()`select key, value from settings where key = any(${KEYS})`).map((row) => ({ key: String(row.key), value: String(row.value) }))
})
test.afterEach(async () => {
  await deleteProductsNamed(PREFIX)
  await database()`delete from settings where key = any(${KEYS})`
  for (const row of kept) await database()`insert into settings (key, value, updated_at) values (${row.key}, ${row.value}, now())`
})

/** A product on the website with two sizes, never set. */
async function makeProduct(name: string): Promise<{ id: string; small: string; large: string }> {
  const id = crypto.randomUUID()
  const small = crypto.randomUUID()
  const large = crypto.randomUUID()
  await database().transaction((tx) => [
    tx`insert into catalog_products (id, handle, title, on_website, option_names) values (${id}, ${`e2e-shipping-setup-${id}`}, ${`${PREFIX}${name}`}, true, '["Size"]'::jsonb)`,
    tx`insert into catalog_variants (id, product_id, position, option_values, price_cents) values (${small}, ${id}, 0, '["Small"]'::jsonb, 100)`,
    tx`insert into catalog_variants (id, product_id, position, option_values, price_cents) values (${large}, ${id}, 1, '["Large"]'::jsonb, 200)`,
  ])
  return { id, small, large }
}

const stored = async (id: string) => {
  const [product] = await database()`select shipping from catalog_products where id = ${id}`
  const variants = await database()`select option_values->>0 as size, shipping from catalog_variants where product_id = ${id} order by position`
  return { product: product.shipping, variants: variants.map((v) => ({ size: String(v.size), shipping: v.shipping })) }
}

const countLine = (page: Page) => page.getByText(/products? on the website (have|has) no shipping set/)
async function unsetCount(page: Page): Promise<number> {
  await page.goto('/products')
  await expect(page.getByRole('heading', { level: 1, name: 'Products' })).toBeVisible()
  const lines = await countLine(page).allTextContents()
  return lines.length === 0 ? 0 : Number(/^(\d+) product/.exec(lines[0])![1])
}
const card = (page: Page) => page.locator('section').filter({ has: page.getByRole('heading', { name: 'Shipping', exact: true }) })

test('boxes, too big, differ by an option, back to the same boxes, freight: each saved and still there after a reload, the list and its count following', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const before = await unsetCount(page)
  const { id } = await makeProduct('Rack')
  expect(await unsetCount(page)).toBe(before + 1)
  const marker = page.getByRole('link', { name: `${PREFIX}Rack` })
  await expect(marker).toContainText('Shipping not set')

  await page.goto(`/products/${id}`)
  const shipping = card(page)
  await expect(shipping.getByText("Not set. This product can't be bought on the website until shipping is set.")).toBeVisible()
  await expect(shipping.getByRole('button', { name: 'Save' })).toHaveCount(0)

  // Boxes, saved, still there after a reload; the variants have nothing of their own
  await shipping.getByRole('button', { name: 'Boxes' }).click()
  await shipping.getByLabel('Length').fill('40')
  await shipping.getByLabel('Width').fill('12.5')
  await shipping.getByLabel('Height').fill('10')
  await shipping.getByLabel('Weight').fill('12')
  await expect(shipping.getByText('Ships as 1 box, 12 lb. Each one a customer buys ships as this box.')).toBeVisible()
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('Saved')).toBeVisible()
  await page.reload()
  await expect(shipping.getByLabel('Width')).toHaveValue('12.5')
  expect(await stored(id)).toEqual({
    product: { kind: 'parcel', boxes: [{ lengthIn: 40, widthIn: 12.5, heightIn: 10, weightLb: 12 }] },
    variants: [{ size: 'Small', shipping: null }, { size: 'Large', shipping: null }],
  })
  expect(await unsetCount(page)).toBe(before)
  await expect(page.getByRole('link', { name: `${PREFIX}Rack` })).toContainText('Boxes')

  // Where the box is bought: typed, saved with the box, a link by its Uline name after a reload; cleared, it is gone
  const uline = 'https://www.uline.com/Product/Detail/S-19096/Corrugated-Boxes-200-Test/48-x-12-x-6-Long-Corrugated-Boxes'
  await page.goto(`/products/${id}`)
  await shipping.getByLabel('Link to buy this box (optional)').fill(uline)
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('Saved')).toBeVisible()
  await page.reload()
  await expect(shipping.getByRole('link', { name: /Uline S-19096, 48 x 12 x 6 Long Corrugated Boxes/ })).toHaveAttribute('href', uline)
  expect((await stored(id)).product.boxes).toEqual([{ lengthIn: 40, widthIn: 12.5, heightIn: 10, weightLb: 12, buyUrl: uline }])
  await shipping.getByLabel('Link to buy this box (optional)').fill('')
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('Saved')).toBeVisible()
  await expect.poll(async () => (await stored(id)).product.boxes).toEqual([{ lengthIn: 40, widthIn: 12.5, heightIn: 10, weightLb: 12 }])

  // A box past what UPS or FedEx carry: said under the box, and nothing is written
  await page.goto(`/products/${id}`)
  await shipping.getByLabel('Length').fill('120')
  await expect(shipping.getByText('Too big for UPS or FedEx. Use Freight, or enter the flat-packed boxes.')).toBeVisible()
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('Saved')).toHaveCount(0)
  expect((await stored(id)).product).toMatchObject({ boxes: [{ lengthIn: 40 }] })

  // Differ by Size: each size its own boxes, both kept after a reload, written to the variants
  await page.reload()
  await shipping.getByLabel('Which boxes').selectOption({ label: 'Boxes differ by: Size' })
  await shipping.getByRole('group', { name: 'Large' }).getByLabel('Weight').fill('20')
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('Saved')).toBeVisible()
  await page.reload()
  await expect(shipping.getByLabel('Which boxes')).toHaveValue('0')
  await expect(shipping.getByRole('group', { name: 'Small' }).getByLabel('Weight')).toHaveValue('12')
  await expect(shipping.getByRole('group', { name: 'Large' }).getByLabel('Weight')).toHaveValue('20')
  const by = await stored(id)
  expect(by.product).toMatchObject({ boxes: [{ weightLb: 12 }] })
  expect(by.variants.map((v) => [v.size, v.shipping.boxes[0].weightLb])).toEqual([['Small', 12], ['Large', 20]])

  // Back to the same boxes: the variants' own values are cleared
  await shipping.getByLabel('Which boxes').selectOption({ label: 'Same boxes for every variant' })
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('Saved')).toBeVisible()
  await expect.poll(async () => (await stored(id)).variants.map((v) => v.shipping)).toEqual([null, null])

  // Freight: a price in dollars, stored as cents, for the whole product
  await shipping.getByRole('button', { name: 'Freight' }).click()
  await shipping.getByLabel('Freight price, each').fill('350.50')
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('Saved')).toBeVisible()
  await page.reload()
  await expect(shipping.getByLabel('Freight price, each')).toHaveValue('$350.50')
  expect(await stored(id)).toEqual({ product: { kind: 'freight', priceCents: 35050 }, variants: [{ size: 'Small', shipping: null }, { size: 'Large', shipping: null }] })
  await page.goto('/products')
  await expect(page.getByRole('link', { name: `${PREFIX}Rack` })).toContainText('Freight')
})

test('boxes that differ by an option, then freight: every variant ships as freight and no override is left', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id } = await makeProduct('Differ then freight')
  await page.goto(`/products/${id}`)
  const shipping = card(page)
  await shipping.getByRole('button', { name: 'Boxes' }).click()
  await shipping.getByLabel('Which boxes').selectOption({ label: 'Boxes differ by: Size' })
  for (const size of ['Small', 'Large']) {
    const group = shipping.getByRole('group', { name: size })
    for (const [label, value] of [['Length', '30'], ['Width', '10'], ['Height', '8'], ['Weight', size === 'Small' ? '12' : '20']]) await group.getByLabel(label).fill(value)
  }
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('Saved')).toBeVisible()
  await expect.poll(async () => (await stored(id)).variants.map((v) => v.shipping !== null)).toEqual([true, true])

  await shipping.getByRole('button', { name: 'Freight' }).click()
  await shipping.getByLabel('Freight price, each').fill('400')
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('Saved')).toBeVisible()
  await page.reload()
  await expect(shipping.getByLabel('Freight price, each')).toHaveValue('$400')
  await expect(shipping.getByText('Set by hand', { exact: true })).toHaveCount(0)
  expect(await stored(id)).toEqual({ product: { kind: 'freight', priceCents: 40000 }, variants: [{ size: 'Small', shipping: null }, { size: 'Large', shipping: null }] })
})

test('a variant added since the card was opened: the save is refused, and nothing is written', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id } = await makeProduct('Stale')
  await page.goto(`/products/${id}`)
  const shipping = card(page)
  await shipping.getByRole('button', { name: 'Boxes' }).click()
  await shipping.getByLabel('Which boxes').selectOption({ label: 'Boxes differ by: Size' })
  for (const size of ['Small', 'Large']) {
    const group = shipping.getByRole('group', { name: size })
    for (const [label, value] of [['Length', '30'], ['Width', '10'], ['Height', '8'], ['Weight', '12']]) await group.getByLabel(label).fill(value)
  }
  // Someone adds a Medium while the card is open
  await database()`insert into catalog_variants (id, product_id, position, option_values, price_cents) values (${crypto.randomUUID()}, ${id}, 2, '["Medium"]'::jsonb, 150)`
  await shipping.getByRole('button', { name: 'Save' }).click()
  await expect(shipping.getByText('The options have changed. Close this and look again.')).toBeVisible()
  await expect(shipping.getByText('Saved')).toHaveCount(0)
  const after = await stored(id)
  expect(after.product).toBeNull()
  expect(after.variants.map((v) => v.shipping)).toEqual([null, null, null])
})

test('a product set by hand is shown, and Start over clears the variants after a confirm', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id, small, large } = await makeProduct('Hand')
  const a = JSON.stringify({ kind: 'parcel', boxes: [{ lengthIn: 1, widthIn: 1, heightIn: 1, weightLb: 1 }] })
  await database()`update catalog_products set shipping = ${a}::jsonb where id = ${id}`
  await database()`update catalog_variants set shipping = ${a}::jsonb where id = ${small}`
  // The one other variant, as a different kind: no option makes these alike
  await database()`update catalog_variants set shipping = '{"kind":"freight","priceCents":500}'::jsonb where id = ${large}`
  await page.goto(`/products/${id}`)
  const shipping = card(page)
  await expect(shipping.getByText('Set by hand', { exact: true }).first()).toBeVisible()
  await expect(shipping.getByText('Freight, $5')).toBeVisible()
  await expect(shipping.getByRole('button', { name: 'Save' })).toHaveCount(0)
  await shipping.getByRole('button', { name: 'Start over' }).click()
  expect((await stored(id)).variants.map((v) => v.shipping)).not.toEqual([null, null])
  await shipping.getByRole('button', { name: 'Clear them all?' }).click()
  await expect.poll(async () => (await stored(id)).variants.map((v) => v.shipping)).toEqual([null, null])
  await expect(shipping.getByLabel('Length')).toBeVisible()
  expect((await stored(id)).product).toEqual(JSON.parse(a))
})

test('the Shopify suggestion opens filled and is stored only when saved', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  const { id } = await makeProduct('Suggested')
  await database()`update catalog_products set size_text = '20 x 36 x 18 in' where id = ${id}`
  await database()`update catalog_variants set weight_lb = 30 where product_id = ${id}`
  await page.goto(`/products/${id}`)
  const shipping = card(page)
  await shipping.getByRole('button', { name: 'Boxes' }).click()
  await expect(shipping.getByText(/^From Shopify: the weight, and the size of the piece plus 2 in a side/)).toBeVisible()
  await expect(shipping.getByLabel('Length')).toHaveValue('22')
  await expect(shipping.getByLabel('Weight')).toHaveValue('30')
  expect((await stored(id)).product).toBeNull()
  await page.reload()
  await expect(shipping.getByText(/^Not set\./)).toBeVisible()
})

test('Settings: each of the three cards saves on its own and is still there after a reload', async ({ page, context, baseURL }) => {
  await context.addCookies([await sessionCookie(admin, baseURL)])
  // Independent of the other tests and of their order: it clears the three keys itself first (playwright.config.ts also runs one worker)
  await database()`delete from settings where key = any(${KEYS})`
  await page.goto('/settings')
  await expect(page.getByText('Not set. Carrier prices and local delivery need this.')).toBeVisible()

  const from = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Ships from' }) })
  await from.getByLabel('Business name').fill('Test Studio')
  await from.getByLabel('Street').fill('1 Test St')
  await from.getByLabel('City').fill('Los Angeles')
  await from.getByLabel('State').selectOption('CA')
  await from.getByLabel('ZIP').fill('90012')
  await from.getByLabel('Phone').fill('555-0100')
  await from.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Ship-from saved.')).toBeVisible()

  const local = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Local delivery' }) })
  await local.getByRole('switch', { name: 'Offer local delivery' }).click()
  await local.getByLabel('Distance').fill('30')
  await local.getByLabel('Fee').fill('45')
  await local.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Local delivery saved.')).toBeVisible()

  const handling = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Handling' }) })
  await handling.getByLabel('Added to each carrier price').fill('7.25')
  await handling.getByRole('button', { name: 'Save' }).click()
  await expect(page.getByText('Handling saved.')).toBeVisible()

  await page.reload()
  await expect(from.getByLabel('ZIP')).toHaveValue('90012')
  await expect(from.getByLabel('State')).toHaveValue('CA')
  await expect(page.getByText('Not set. Carrier prices and local delivery need this.')).toHaveCount(0)
  await expect(local.getByRole('switch', { name: 'Offer local delivery' })).toHaveAttribute('aria-checked', 'true')
  await expect(local.getByLabel('Distance')).toHaveValue('30')
  await expect(local.getByLabel('Fee')).toHaveValue('$45')
  await expect(local.getByText(/within 30 miles of the ship-from ZIP/)).toBeVisible()
  await expect(handling.getByLabel('Added to each carrier price')).toHaveValue('$7.25')
  const rows = await database()`select key, value from settings where key = any(${KEYS}) order by key`
  expect(rows.map((row) => [row.key, JSON.parse(String(row.value))])).toEqual([
    ['local_delivery', { enabled: true, radiusMiles: 30, feeCents: 4500 }],
    ['ship_from', { name: 'Test Studio', street1: '1 Test St', street2: '', city: 'Los Angeles', state: 'CA', zip: '90012', phone: '555-0100' }],
    ['shipping_handling', { cents: 725 }],
  ])
})

test("the fill script's batch on a real database: the app's own write between two guards, a setting only where none is, and a product someone set meanwhile stops all of it", async () => {
  const one = await makeProduct('Fill one')
  const two = await makeProduct('Fill two')
  const sized = await makeProduct('Fill by size')
  const ids = [one.id, two.id, sized.id]
  await database()`update catalog_products set size_text = '10 x 20 x 30 in' where id = any(${ids})`
  await database()`update catalog_variants set weight_lb = 12 where product_id = any(${[one.id, two.id]})`
  await database()`update catalog_variants set weight_lb = 5 where id = ${sized.small}`
  await database()`update catalog_variants set weight_lb = 9 where id = ${sized.large}`
  await database()`delete from settings where key = any(${KEYS})`
  await database()`insert into settings (key, value, updated_at) values ('shipping_handling', '{"cents":725}', now())`

  // The real batch function, planned from this test's own products only
  const deps = fillDatabase(e2eDatabaseAddress())
  const read = async (): Promise<FillRows> => {
    const all = await deps.read()
    return { products: all.products.filter((p) => ids.includes(p.id)), variants: all.variants.filter((v) => ids.includes(v.productId)), settings: all.settings }
  }
  const box = (weightLb: number) => ({ kind: 'parcel', boxes: [{ lengthIn: 12, widthIn: 22, heightIn: 32, weightLb }] })
  const settingsNow = async () => Object.fromEntries((await database()`select key, value from settings where key = any(${KEYS})`).map((row) => [String(row.key), String(row.value)]))

  // Someone saves a Shipping card between the plan and the batch: the batch stops, names the product, and writes nothing at all
  const stale = statementsFor(planFill(await read()))
  await database()`update catalog_products set shipping = '{"kind":"freight","priceCents":25000}'::jsonb where id = ${two.id}`
  const failure = await deps.write(stale).then(() => null, (error: unknown) => error)
  expect(guardedProductOf(failure)).toBe(two.id)
  expect((await stored(one.id)).product).toBeNull()
  expect((await stored(sized.id)).product).toBeNull()
  expect(await settingsNow()).toEqual({ shipping_handling: '{"cents":725}' })

  // Planned again: the one that is set is left alone, the others are written, the setting with a row is kept
  const plan = planFill(await read())
  expect(plan.products.map((p) => p.outcome).sort()).toEqual(['fill', 'fill', 'kept'])
  const statements = statementsFor(plan)
  const counts = await deps.write(statements)
  expect(statements.map((s, at) => (s.kind === 'write' || s.kind === 'setting' ? counts[at] : null)).filter((n) => n !== null)).toEqual([1, 1, 1])
  expect(await stored(one.id)).toEqual({ product: box(12), variants: [{ size: 'Small', shipping: null }, { size: 'Large', shipping: null }] })
  expect(await stored(sized.id)).toEqual({ product: box(5), variants: [{ size: 'Small', shipping: box(5) }, { size: 'Large', shipping: box(9) }] })
  expect((await stored(two.id)).product).toEqual({ kind: 'freight', priceCents: 25000 })
  expect(await settingsNow()).toEqual({ shipping_handling: '{"cents":725}', local_delivery: '{"enabled":true,"radiusMiles":10,"feeCents":2000,"freeFromCents":25000}' })

  // Again: nothing is left to write
  const after = planFill(await read())
  expect(after.products.map((p) => p.outcome).sort()).toEqual(['kept', 'same', 'same'])
  expect(statementsFor(after)).toEqual([])
})
