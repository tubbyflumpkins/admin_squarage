import {
  COPIED_SETTINGS,
  LEFT_SETTINGS,
  planShippingCopy,
  runShippingCopy,
  statementsFor,
  GUARD_MARK,
  summaryLines,
  type SetupRows,
  type Statement,
} from './copyShippingSetup'

const box = { kind: 'parcel', boxes: [{ lengthIn: 40, widthIn: 20, heightIn: 8, weightLb: 35 }] }
const small = { kind: 'parcel', boxes: [{ lengthIn: 20, widthIn: 20, heightIn: 8, weightLb: 15 }] }
const freight = { kind: 'freight', priceCents: 25000 }
const LOCAL = JSON.stringify({ enabled: true, radiusMiles: 30, feeCents: 5000 })
const HANDLING = JSON.stringify({ cents: 300 })
const SHIP_FROM = JSON.stringify({ name: 'Studio', street1: '1 Main St', street2: '', city: 'Town', state: 'CA', zip: '90001', phone: '555 0100' })

function source(): SetupRows {
  return {
    products: [
      { id: 'p-rack', handle: 'rack', shipping: box },
      { id: 'p-shelf', handle: 'shelf', shipping: small },
      { id: 'p-table', handle: 'table', shipping: freight },
      { id: 'p-plain', handle: 'plain', shipping: null },
      { id: 'p-gone', handle: 'gone', shipping: box },
    ],
    variants: [
      { id: 'v-rack', productId: 'p-rack', optionValues: ['Oak'], shipping: null },
      { id: 'v-shelf-s', productId: 'p-shelf', optionValues: ['Small'], shipping: null },
      { id: 'v-shelf-l', productId: 'p-shelf', optionValues: ['Large'], shipping: box },
      { id: 'v-table', productId: 'p-table', optionValues: [], shipping: null },
      { id: 'v-plain', productId: 'p-plain', optionValues: [], shipping: null },
      { id: 'v-gone', productId: 'p-gone', optionValues: [], shipping: null },
    ],
    photos: [
      { id: 'ph-1', productId: 'p-shelf', optionValues: ['Large'] },
      { id: 'ph-2', productId: 'p-shelf', optionValues: [] },
      { id: 'ph-3', productId: 'p-rack', optionValues: ['Walnut'] },
      { id: 'ph-4', productId: 'p-gone', optionValues: ['Oak'] },
    ],
    settings: { local_delivery: LOCAL, shipping_handling: HANDLING, ship_from: SHIP_FROM },
  }
}

function target(): SetupRows {
  return {
    products: [
      { id: 'p-rack', handle: 'rack', shipping: null },
      { id: 'p-shelf', handle: 'shelf', shipping: null },
      { id: 'p-table', handle: 'table', shipping: null },
      { id: 'p-plain', handle: 'plain', shipping: null },
      { id: 'p-new', handle: 'new-on-target', shipping: null },
    ],
    variants: [
      { id: 'v-rack', productId: 'p-rack', optionValues: ['Oak'], shipping: null },
      { id: 'v-shelf-s', productId: 'p-shelf', optionValues: ['Small'], shipping: null },
      { id: 'v-shelf-l', productId: 'p-shelf', optionValues: ['Large'], shipping: null },
      { id: 'v-table', productId: 'p-table', optionValues: [], shipping: null },
      { id: 'v-plain', productId: 'p-plain', optionValues: [], shipping: null },
      { id: 'v-new', productId: 'p-new', optionValues: [], shipping: null },
    ],
    photos: [
      { id: 'ph-1', productId: 'p-shelf', optionValues: [] },
      { id: 'ph-2', productId: 'p-shelf', optionValues: [] },
      { id: 'ph-3', productId: 'p-rack', optionValues: [] },
    ],
    settings: {},
  }
}

describe('planShippingCopy', () => {
  test('a product and its variants are copied whole, matched by id', () => {
    const plan = planShippingCopy(source(), target())
    expect(plan.productWrites).toEqual([
      { id: 'p-rack', shipping: box },
      { id: 'p-shelf', shipping: small },
      { id: 'p-table', shipping: freight },
    ])
    expect(plan.variantWrites).toEqual([{ id: 'v-shelf-l', productId: 'p-shelf', shipping: box }])
    const lines = Object.fromEntries(plan.products.map((p) => [p.handle, p]))
    expect(lines.rack).toMatchObject({ outcome: 'copy', state: 'parcel' })
    expect(lines.table).toMatchObject({ outcome: 'copy', state: 'freight' })
    expect(lines.plain).toMatchObject({ outcome: 'none' })
  })

  test('a product the target lacks is listed by id and skipped', () => {
    const plan = planShippingCopy(source(), target())
    expect(plan.products.find((p) => p.id === 'p-gone')).toMatchObject({ outcome: 'missing' })
    expect(plan.productWrites.some((w) => w.id === 'p-gone')).toBe(false)
    expect(plan.targetOnly).toBe(1)
  })

  test('a product already set on the target is never written over, same or not', () => {
    const t = target()
    t.products[0].shipping = box
    t.products[1].shipping = freight
    const plan = planShippingCopy(source(), t)
    expect(plan.products.find((p) => p.handle === 'rack')).toMatchObject({ outcome: 'same' })
    expect(plan.products.find((p) => p.handle === 'shelf')).toMatchObject({ outcome: 'kept' })
    expect(plan.productWrites.map((w) => w.id)).toEqual(['p-table'])
    expect(plan.variantWrites).toEqual([])
  })

  test('a variant override on the target alone also keeps the product as the target has it', () => {
    const t = target()
    t.variants[1].shipping = box
    const plan = planShippingCopy(source(), t)
    expect(plan.products.find((p) => p.handle === 'shelf')).toMatchObject({ outcome: 'kept' })
  })

  test('a product whose boxes differ by variant is skipped when the variants do not match one to one', () => {
    const t = target()
    t.variants.push({ id: 'v-shelf-xl', productId: 'p-shelf', optionValues: ['XL'], shipping: null })
    const plan = planShippingCopy(source(), t)
    expect(plan.products.find((p) => p.handle === 'shelf')).toMatchObject({ outcome: 'variants' })
    expect(plan.productWrites.some((w) => w.id === 'p-shelf')).toBe(false)
    expect(plan.variantWrites).toEqual([])
  })

  test('a variant under another product on the target does not match', () => {
    const t = target()
    t.variants[2].productId = 'p-rack'
    const plan = planShippingCopy(source(), t)
    expect(plan.products.find((p) => p.handle === 'shelf')).toMatchObject({ outcome: 'variants' })
  })

  test('a stored value the app cannot read is not copied', () => {
    const s = source()
    s.products[0].shipping = { kind: 'parcel', boxes: [] }
    const plan = planShippingCopy(s, target())
    expect(plan.products.find((p) => p.handle === 'rack')).toMatchObject({ outcome: 'unreadable' })
    expect(plan.productWrites.some((w) => w.id === 'p-rack')).toBe(false)
  })

  test('photo option values fill an empty photo when every value is one of the product\'s own', () => {
    const plan = planShippingCopy(source(), target())
    // ph-1: Large is a shelf value. ph-3: Walnut is no rack value on the target. ph-4: the photo is not on the target.
    expect(plan.photoWrites).toEqual([{ id: 'ph-1', productId: 'p-shelf', optionValues: ['Large'] }])
    expect(plan.photos).toMatchObject({ toCopy: 1, foreign: ['ph-3'], missing: ['ph-4'], same: 0, kept: 0 })
  })

  test('a photo that already holds values on the target is left as it is', () => {
    const t = target()
    t.photos[0].optionValues = ['Small']
    const plan = planShippingCopy(source(), t)
    expect(plan.photoWrites).toEqual([])
    expect(plan.photos.kept).toBe(1)
  })

  test('local delivery and handling are copied when the target has none; the ship-from never is', () => {
    const plan = planShippingCopy(source(), target())
    expect(plan.settingWrites).toEqual([
      { key: 'local_delivery', value: LOCAL },
      { key: 'shipping_handling', value: HANDLING },
    ])
    expect(COPIED_SETTINGS).toEqual(['local_delivery', 'shipping_handling'])
    expect(LEFT_SETTINGS).toEqual(['ship_from'])
    expect(plan.settings.find((s) => s.key === 'ship_from')).toMatchObject({ outcome: 'never', setOnTarget: false })
  })

  test('local delivery with a free-from amount is copied whole, as stored; one whose amount is not valid is not copied', () => {
    const s = source()
    s.settings.local_delivery = '{"enabled":true,"radiusMiles":10,"feeCents":2000,"freeFromCents":25000}'
    expect(planShippingCopy(s, target()).settingWrites).toContainEqual({ key: 'local_delivery', value: '{"enabled":true,"radiusMiles":10,"feeCents":2000,"freeFromCents":25000}' })
    s.settings.local_delivery = '{"enabled":true,"radiusMiles":10,"feeCents":2000,"freeFromCents":0}'
    const plan = planShippingCopy(s, target())
    expect(plan.settingWrites.map((write) => write.key)).toEqual(['shipping_handling'])
    expect(plan.settings.find((x) => x.key === 'local_delivery')).toMatchObject({ outcome: 'unreadable' })
  })

  test('a setting the target holds is left alone; one the source cannot read is not copied', () => {
    const s = source()
    s.settings.shipping_handling = '{"cents":-1}'
    const t = target()
    t.settings.local_delivery = JSON.stringify({ enabled: false, radiusMiles: 10, feeCents: 0 })
    const plan = planShippingCopy(s, t)
    expect(plan.settingWrites).toEqual([])
    expect(plan.settings.find((x) => x.key === 'local_delivery')).toMatchObject({ outcome: 'kept' })
    expect(plan.settings.find((x) => x.key === 'shipping_handling')).toMatchObject({ outcome: 'unreadable' })
  })

  test('running again after an apply has nothing to do', () => {
    const plan = planShippingCopy(source(), target())
    const after = target()
    for (const w of plan.productWrites) after.products.find((p) => p.id === w.id)!.shipping = w.shipping
    for (const w of plan.variantWrites) after.variants.find((v) => v.id === w.id)!.shipping = w.shipping
    for (const w of plan.photoWrites) after.photos.find((p) => p.id === w.id)!.optionValues = w.optionValues
    for (const w of plan.settingWrites) after.settings[w.key] = w.value
    const again = planShippingCopy(source(), after)
    expect(again.productWrites).toEqual([])
    expect(again.variantWrites).toEqual([])
    expect(again.photoWrites).toEqual([])
    expect(again.settingWrites).toEqual([])
    expect(again.products.filter((p) => p.outcome === 'copy')).toEqual([])
  })
})

describe('summaryLines', () => {
  test('per product its handle, boxes or freight and what happens; never a setting\'s value', () => {
    const text = summaryLines(planShippingCopy(source(), target())).join('\n')
    expect(text).toContain('rack: Boxes, copy')
    expect(text).toContain('table: Freight, copy')
    expect(text).toContain('shelf: Boxes, copy (boxes differ by variant: 1 variant)')
    expect(text).toContain('gone: Boxes, not in the target, skipped (id p-gone)')
    expect(text).toContain('ship_from: never copied')
    expect(text).not.toContain('Main St')
    expect(text).not.toContain('5000')
    expect(text).not.toContain('radiusMiles')
  })
})

test('a long list of photo ids is cut to ten, with how many more', () => {
  const s = source()
  const t = target()
  for (let i = 0; i < 12; i++) s.photos.push({ id: `ph-x${i}`, productId: 'p-shelf', optionValues: ['Large'] })
  const text = summaryLines(planShippingCopy(s, t)).join('\n')
  expect(text).toContain('not in the target under the same product, skipped (13): ph-4, ph-x0')
  expect(text).toContain('ph-x8 and 3 more')
  expect(text).not.toContain('ph-x9')
})

describe('statementsFor', () => {
  test('each write only fills what is still empty, and settings are inserted only when absent', () => {
    const statements = statementsFor(planShippingCopy(source(), target()))
    const texts = statements.map((s) => s.text)
    expect(texts.filter((t) => t.startsWith('update catalog_products')).every((t) => t.includes('shipping is null'))).toBe(true)
    expect(texts.filter((t) => t.startsWith('update catalog_variants')).every((t) => t.includes('shipping is null') && t.includes('product_id ='))).toBe(true)
    expect(texts.filter((t) => t.startsWith('update catalog_photos')).every((t) => t.includes("option_values = '[]'::jsonb"))).toBe(true)
    expect(texts.filter((t) => t.startsWith('insert into settings')).every((t) => t.includes('on conflict (key) do nothing'))).toBe(true)
    // 3 products and 1 variant override, a guard after each product, 1 photo, 2 settings
    expect(statements).toHaveLength(3 + 1 + 3 + 1 + 2)
    expect(statements.filter((s) => s.kind !== 'guard').every((s) => s.text.includes('returning'))).toBe(true)
  })

  test('each product is followed by its guard: the batch fails unless the product and all its variants now hold exactly the planned values', () => {
    const statements = statementsFor(planShippingCopy(source(), target()))
    expect(statements.map((s) => `${s.kind} ${String(s.params.at(s.kind === 'product' ? 1 : s.kind === 'variant' ? 2 : 0))}`).slice(0, 7)).toEqual([
      'product p-rack', 'guard p-rack',
      'product p-shelf', 'variant p-shelf', 'guard p-shelf',
      'product p-table', 'guard p-table',
    ])
    const guard = statements.find((s) => s.kind === 'guard' && s.params[0] === 'p-shelf')!
    // A volatile empty piece, so Postgres cannot fold the cast while planning (it would fail every guard, met or not)
    expect(guard.text).toContain(`('${GUARD_MARK} ' || $1::text || substr(clock_timestamp()::text, 1, 0))::int`)
    expect(guard.text).toContain('shipping from catalog_products where id = $1) is distinct from $2::jsonb')
    expect(guard.text).toContain('v.shipping is distinct from')
    expect(guard.params).toEqual(['p-shelf', JSON.stringify(small), JSON.stringify([{ id: 'v-shelf-l', shipping: box }])])
  })

  test('the time each row changed is set as the Shipping card sets it (updated_at = now())', () => {
    const statements = statementsFor(planShippingCopy(source(), target()))
    for (const s of statements.filter((x) => x.kind === 'product' || x.kind === 'variant' || x.kind === 'photo')) expect(s.text).toContain('updated_at = now()')
    expect(summaryLines(planShippingCopy(source(), target())).join('\n')).toContain('updated_at set to now on each row written, as the Shipping card')
  })
})

describe('runShippingCopy', () => {
  const PROD = 'postgresql://u:p@ep-prod-123.example.neon.tech/db'
  const COPY = 'postgresql://u:p@ep-copy-456-pooler.example.neon.tech/db'

  function harness(over: { source?: SetupRows; target?: SetupRows; write?: (s: Statement[]) => Promise<number[]> } = {}) {
    const lines: string[] = []
    const reads: string[] = []
    const writes: Statement[][] = []
    const build = () => ({
      source: { read: async () => (reads.push('source'), over.source ?? source()) },
      target: { read: async () => (reads.push('target'), over.target ?? target()) },
      write: over.write ?? (async (s: Statement[]) => (writes.push(s), s.map(() => 1))),
    })
    return { lines, reads, writes, build, log: (l: string) => lines.push(l) }
  }

  test('a dry run reads both, prints the labels and writes nothing', async () => {
    const h = harness()
    const code = await runShippingCopy(['--production'], { source: COPY, target: PROD }, h.log, h.build)
    expect(code).toBe(0)
    expect(h.writes).toEqual([])
    expect(h.lines[0]).toBe('Source: ep-copy-456')
    expect(h.lines[1]).toBe('Target: ep-prod-123')
    expect(h.lines.at(-1)).toContain('--apply --host ep-prod-123')
    expect(h.lines.join('\n')).not.toContain('example.neon.tech')
  })

  test('refuses the same database as source and target before reading', async () => {
    const h = harness()
    await expect(runShippingCopy(['--production'], { source: PROD.replace('ep-prod-123', 'ep-prod-123-pooler'), target: PROD }, h.log, h.build)).rejects.toThrow(/same database/)
    expect(h.reads).toEqual([])
  })

  test('refuses without --production, a missing connection, or an apply naming another host, before reading', async () => {
    const h = harness()
    await expect(runShippingCopy([], { source: COPY, target: PROD }, h.log, h.build)).rejects.toThrow(/--production/)
    await expect(runShippingCopy(['--production'], { source: undefined, target: PROD }, h.log, h.build)).rejects.toThrow(/SOURCE_DATABASE_URL/)
    await expect(runShippingCopy(['--production'], { source: COPY, target: '' }, h.log, h.build)).rejects.toThrow(/DATABASE_URL/)
    await expect(runShippingCopy(['--production', '--apply', '--host', 'ep-copy-456'], { source: COPY, target: PROD }, h.log, h.build)).rejects.toThrow(/not this database/)
    await expect(runShippingCopy(['--production', '--bogus'], { source: COPY, target: PROD }, h.log, h.build)).rejects.toThrow(/Usage/)
    expect(h.reads).toEqual([])
  })

  test('the tests\' run needs no --production and refuses it', async () => {
    const h = harness()
    expect(await runShippingCopy(['--e2e'], { source: COPY, target: PROD }, h.log, h.build)).toBe(0)
    await expect(runShippingCopy(['--e2e', '--production'], { source: COPY, target: PROD }, h.log, h.build)).rejects.toThrow(/Pick one/)
  })

  test('an apply writes every statement in one batch and says what landed', async () => {
    const h = harness()
    const code = await runShippingCopy(['--production', '--apply', '--host', 'ep-prod-123'], { source: COPY, target: PROD }, h.log, h.build)
    expect(code).toBe(0)
    expect(h.writes).toHaveLength(1)
    expect(h.writes[0]).toHaveLength(10)
    expect(h.lines.join('\n')).toContain('Wrote 3 products, 1 variant, 1 photo, 2 settings.')
  })

  test('a row already filled when the batch ran is said as a row, whatever its kind', async () => {
    // The product's own update touched nothing (the owner set the same value meanwhile), its guard passed
    const h = harness({ write: async (st: Statement[]) => st.map((x) => (x.kind === 'product' && x.params[1] === 'p-rack' ? 0 : 1)) })
    expect(await runShippingCopy(['--production', '--apply', '--host', 'ep-prod-123'], { source: COPY, target: PROD }, h.log, h.build)).toBe(0)
    const text = h.lines.join('\n')
    expect(text).toContain('Wrote 2 products, 1 variant, 1 photo, 2 settings.')
    expect(text).toContain('Some rows were already filled when the batch ran')
    expect(text).not.toContain('Some photos or settings')
  })

  test('an apply with nothing to do writes nothing', async () => {
    const empty: SetupRows = { products: [], variants: [], photos: [], settings: {} }
    const h = harness({ source: empty })
    expect(await runShippingCopy(['--production', '--apply', '--host', 'ep-prod-123'], { source: COPY, target: PROD }, h.log, h.build)).toBe(0)
    expect(h.writes).toEqual([])
    expect(h.lines.at(-1)).toBe('Nothing to write.')
  })

  test('a product changed on the target during the run: the whole batch rolled back, and its id said', async () => {
    const h = harness({ write: async () => { throw Object.assign(new Error(`invalid input syntax for type integer: "${GUARD_MARK} p-shelf" on host ep-prod-123.example.neon.tech`), { code: '22P02' }) } })
    const code = await runShippingCopy(['--production', '--apply', '--host', 'ep-prod-123'], { source: COPY, target: PROD }, h.log, h.build)
    expect(code).toBe(1)
    const text = h.lines.join('\n')
    expect(text).toContain('Product p-shelf changed on the target while this ran. Nothing was written: the batch rolled back.')
    expect(text).not.toContain('example.neon.tech')
    expect(text).not.toContain('invalid input')
  })

  test('a failed batch says so without the error\'s text', async () => {
    const h = harness({ write: async () => { throw Object.assign(new Error('host ep-prod-123.example.neon.tech refused'), { code: '57P01' }) } })
    const code = await runShippingCopy(['--production', '--apply', '--host', 'ep-prod-123'], { source: COPY, target: PROD }, h.log, h.build)
    expect(code).toBe(1)
    const text = h.lines.join('\n')
    expect(text).toContain('The batch failed (57P01)')
    expect(text).not.toContain('example.neon.tech')
  })
})
