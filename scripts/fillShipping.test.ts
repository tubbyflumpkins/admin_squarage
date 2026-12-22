import { describe, expect, it } from 'vitest'
import { parseProductShipping } from '@/shipping/productShipping'
import { FLAT_PACKS, GUARD_MARK, isCopyLabel, planFill, runFill, statementsFor, summaryLines, type FillDeps, type FillRows, type Statement } from './fillShipping'

const COPY = 'postgres://u:p@ep-falling-dream-a1b2c3d4-pooler.example.test/db'
const COPY_LABEL = 'ep-falling-dream-a1b2c3d4'
const E2E = 'postgres://u:p@ep-quiet-tests-z9y8x7w6.example.test/db'

const colours = ['Birch', 'Oak', 'Walnut']
const sizes = [
  ['Small', 25],
  ['Medium', 35],
  ['Large', 45],
] as const

/** The copy as it stands: one of each kind of product. */
function rows(): FillRows {
  return {
    products: [
      { id: 'p-harper', handle: 'the-harper', sizeText: '1 x 2 x 1 ft', optionNames: ['Color'], shipping: null },
      { id: 'p-pose', handle: 'mateo-pose', sizeText: '28 x 18 x 29 inches ', optionNames: ['Color'], shipping: null },
      { id: 'p-short', handle: 'wall-mounted-shelf', sizeText: '45L x 24H x 10D', optionNames: ['Color'], shipping: null },
      { id: 'p-rack', handle: 'shoe-rack', sizeText: '**SMALL: **\nLength: 42"   Height: 19"   Depth: 11"', optionNames: ['Color', 'Size'], shipping: null },
      { id: 'p-tall', handle: 'the-bookcase', sizeText: '75L x 75H x 10D', optionNames: ['Color'], shipping: null },
      { id: 'p-corner', handle: 'warped-corner-shelf', sizeText: 'Flip the piece to reverse side lengths.', optionNames: ['Color'], shipping: null },
      { id: 'p-tall-corner', handle: 'corner-shelf-full', sizeText: 'Flip the piece to reverse side lengths.', optionNames: ['Color'], shipping: null },
    ],
    variants: [
      { id: 'v-harper-1', productId: 'p-harper', optionValues: ['Blue'], weightLb: 50, shipping: null },
      { id: 'v-harper-2', productId: 'p-harper', optionValues: ['Red'], weightLb: 50, shipping: null },
      { id: 'v-pose-1', productId: 'p-pose', optionValues: ['Blue'], weightLb: 25, shipping: null },
      { id: 'v-short-1', productId: 'p-short', optionValues: ['Birch'], weightLb: 50, shipping: null },
      ...colours.flatMap((colour) => sizes.map(([size, weightLb]) => ({ id: `v-rack-${colour}-${size}`, productId: 'p-rack', optionValues: [colour, size], weightLb, shipping: null }))),
      { id: 'v-tall-1', productId: 'p-tall', optionValues: ['Birch'], weightLb: 60, shipping: null },
      { id: 'v-corner-1', productId: 'p-corner', optionValues: ['Birch'], weightLb: 40, shipping: null },
      { id: 'v-tall-corner-1', productId: 'p-tall-corner', optionValues: ['Birch'], weightLb: 55, shipping: null },
    ],
    settings: [],
  }
}

const lineOf = (plan: ReturnType<typeof planFill>, handle: string) => plan.products.find((p) => p.handle === handle)!
const parcel = (lengthIn: number, widthIn: number, heightIn: number, weightLb: number) => ({ kind: 'parcel', boxes: [{ lengthIn, widthIn, heightIn, weightLb }] })

describe('planFill: the products', () => {
  it('fills a product the card has a whole suggestion for: Shopify\'s weight, the piece plus 2 in a side, one box', () => {
    const plan = planFill(rows())
    expect(lineOf(plan, 'the-harper')).toMatchObject({ outcome: 'fill', setup: { product: parcel(14, 26, 14, 50), differBy: null, groups: [] } })
    expect(lineOf(plan, 'mateo-pose')).toMatchObject({ outcome: 'fill', setup: { product: parcel(30, 20, 31, 25), differBy: null, groups: [] } })
  })

  it('fills the four Warped shelves with their flat-pack box as given, never the piece plus 2 in, at Shopify\'s weight', () => {
    const plan = planFill(rows())
    expect(lineOf(plan, 'wall-mounted-shelf')).toMatchObject({ outcome: 'fill', setup: { product: parcel(47, 14, 6, 50), differBy: null, groups: [] } })
    expect(lineOf(plan, 'warped-corner-shelf')).toMatchObject({ outcome: 'fill', setup: { product: parcel(50, 34, 6, 40), differBy: null, groups: [] } })
    expect(lineOf(plan, 'corner-shelf-full')).toMatchObject({ outcome: 'fill', setup: { product: parcel(72, 34, 8, 55), differBy: null, groups: [] } })
    expect(lineOf(plan, 'the-bookcase')).toMatchObject({ outcome: 'fill', setup: { product: parcel(78, 15, 9, 60), differBy: null, groups: [] } })
  })

  it('fills the shoe rack by Size: three flat-pack boxes as given, each at its size\'s weight', () => {
    const line = lineOf(planFill(rows()), 'shoe-rack')
    expect(line.outcome).toBe('fill')
    expect(line.setup).toEqual({
      product: parcel(44, 13, 6, 25),
      differBy: 1,
      groups: [
        { value: 'Small', shipping: parcel(44, 13, 6, 25) },
        { value: 'Medium', shipping: parcel(44, 13, 7, 35) },
        { value: 'Large', shipping: parcel(44, 13, 7, 45) },
      ],
    })
  })

  it('the flat packs are the five Warped pieces, and nothing is left not set', () => {
    expect(Object.keys(FLAT_PACKS).sort()).toEqual(['corner-shelf-full', 'shoe-rack', 'the-bookcase', 'wall-mounted-shelf', 'warped-corner-shelf'])
    expect(planFill(rows()).products.map((p) => p.outcome)).toEqual(Array.from({ length: 7 }, () => 'fill'))
  })

  it('a flat pack whose weights differ by one option keeps the one box size, each value at its own weight', () => {
    const before = rows()
    before.products.find((p) => p.id === 'p-tall')!.optionNames = ['Finish']
    before.variants.push({ id: 'v-tall-2', productId: 'p-tall', optionValues: ['Oak'], weightLb: 64, shipping: null })
    expect(lineOf(planFill(before), 'the-bookcase').setup).toEqual({
      product: parcel(78, 15, 9, 60),
      differBy: 0,
      groups: [{ value: 'Birch', shipping: parcel(78, 15, 9, 60) }, { value: 'Oak', shipping: parcel(78, 15, 9, 64) }],
    })
  })

  it('every value it fills is one the app reads', () => {
    for (const line of planFill(rows()).products.filter((p) => p.outcome === 'fill')) {
      expect(parseProductShipping(line.setup!.product)).not.toBeNull()
      for (const group of line.setup!.groups) expect(parseProductShipping(group.shipping)).not.toBeNull()
    }
  })

  it('never fills a product that is set already, whatever it holds', () => {
    const before = rows()
    before.products[0].shipping = { kind: 'freight', priceCents: 25000 }
    expect(lineOf(planFill(before), 'the-harper')).toMatchObject({ outcome: 'kept', setup: null })
  })

  it('never fills a product one of whose variants has its own shipping', () => {
    const before = rows()
    before.variants[1].shipping = parcel(10, 10, 10, 5)
    expect(lineOf(planFill(before), 'the-harper')).toMatchObject({ outcome: 'kept', setup: null })
  })

  it('reads a product that already holds exactly the fill as the same', () => {
    const before = rows()
    before.products[0].shipping = parcel(14, 26, 14, 50)
    before.products[3].shipping = parcel(44, 13, 6, 25)
    for (const variant of before.variants.filter((v) => v.productId === 'p-rack')) {
      const size = variant.optionValues[1]
      variant.shipping = size === 'Small' ? parcel(44, 13, 6, 25) : size === 'Medium' ? parcel(44, 13, 7, 35) : parcel(44, 13, 7, 45)
    }
    const plan = planFill(before)
    expect(lineOf(plan, 'the-harper').outcome).toBe('same')
    expect(lineOf(plan, 'shoe-rack').outcome).toBe('same')
  })

  it('does not fill a product whose size it cannot read, and gives the app\'s own words for it', () => {
    const before = rows()
    before.products.push({ id: 'p-new', handle: 'a-new-piece', sizeText: 'About so big', optionNames: [], shipping: null })
    before.variants.push({ id: 'v-new', productId: 'p-new', optionValues: [], weightLb: 30, shipping: null })
    const line = lineOf(planFill(before), 'a-new-piece')
    expect(line).toMatchObject({ outcome: 'refused', setup: null })
    expect(line.why).toContain('Enter the length.')
  })

  it('does not fill a piece the carriers cannot take: the app\'s check refuses it', () => {
    const before = rows()
    before.products.push({ id: 'p-big', handle: 'a-big-piece', sizeText: '75 x 75 x 10 in', optionNames: [], shipping: null })
    before.variants.push({ id: 'v-big', productId: 'p-big', optionValues: [], weightLb: 60, shipping: null })
    const line = lineOf(planFill(before), 'a-big-piece')
    expect(line.outcome).toBe('refused')
    expect(line.why).toContain('Too big for UPS or FedEx')
  })

  it('does not fill a product with no weight, or with no variant', () => {
    const before = rows()
    before.variants[2].weightLb = null
    before.products.push({ id: 'p-bare', handle: 'bare', sizeText: '10 x 10 x 10 in', optionNames: [], shipping: null })
    const plan = planFill(before)
    expect(lineOf(plan, 'mateo-pose')).toMatchObject({ outcome: 'refused' })
    expect(lineOf(plan, 'mateo-pose').why).toContain('Enter the weight.')
    expect(lineOf(plan, 'bare')).toMatchObject({ outcome: 'refused', why: 'It has no variant.' })
  })

  it('does not fill the shoe rack when its weights no longer line up with Size, or a size has no box given', () => {
    const odd = rows()
    odd.variants.find((v) => v.id === 'v-rack-Oak-Small')!.weightLb = 99
    expect(lineOf(planFill(odd), 'shoe-rack').outcome).toBe('refused')
    const more = rows()
    more.variants.push({ id: 'v-rack-Birch-Huge', productId: 'p-rack', optionValues: ['Birch', 'Huge'], weightLb: 70, shipping: null })
    const line = lineOf(planFill(more), 'shoe-rack')
    expect(line.outcome).toBe('refused')
    expect(line.why).toContain('Enter the length.')
  })
})

describe('planFill: the settings', () => {
  it('fills local delivery (10 miles, $20, free from $250) and handling ($0) where no row is, and never the ship-from', () => {
    const plan = planFill(rows())
    expect(plan.settings).toEqual([
      { key: 'local_delivery', outcome: 'fill', value: JSON.stringify({ enabled: true, radiusMiles: 10, feeCents: 2000, freeFromCents: 25000 }) },
      { key: 'shipping_handling', outcome: 'fill', value: JSON.stringify({ cents: 0 }) },
      { key: 'ship_from', outcome: 'never', set: false },
    ])
  })

  it('leaves a setting that has a row alone', () => {
    const before = rows()
    before.settings = ['local_delivery', 'ship_from']
    expect(planFill(before).settings).toEqual([
      { key: 'local_delivery', outcome: 'kept' },
      { key: 'shipping_handling', outcome: 'fill', value: JSON.stringify({ cents: 0 }) },
      { key: 'ship_from', outcome: 'never', set: true },
    ])
  })
})

describe('summaryLines', () => {
  it('says each product with its boxes, and the settings', () => {
    const lines = summaryLines(planFill(rows()))
    expect(lines).toContain('  the-harper: fill, 1 box, 14 × 26 × 14 in, 50 lb')
    expect(lines).toContain('  wall-mounted-shelf: fill, 1 box, 47 × 14 × 6 in, 50 lb')
    expect(lines).toContain('  warped-corner-shelf: fill, 1 box, 50 × 34 × 6 in, 40 lb')
    expect(lines).toContain('  corner-shelf-full: fill, 1 box, 72 × 34 × 8 in, 55 lb')
    expect(lines).toContain('  the-bookcase: fill, 1 box, 78 × 15 × 9 in, 60 lb')
    expect(lines).toContain('  shoe-rack: fill, boxes differ by Size: Small 44 × 13 × 6 in, 25 lb; Medium 44 × 13 × 7 in, 35 lb; Large 44 × 13 × 7 in, 45 lb')
    expect(lines).toContain('  local_delivery: fill (on, 10 miles, $20, free from $250)')
    expect(lines).toContain('  shipping_handling: fill ($0)')
    expect(lines).toContain('  ship_from: never written here (the owner types it in Settings); NOT set yet')
    expect(lines.at(-1)).toBe('To write: 7 products, 2 settings.')
  })

  it('holds no id of a product it fills', () => {
    expect(summaryLines(planFill(rows())).join('\n')).not.toMatch(/p-harper|v-harper/)
  })
})

describe('statementsFor', () => {
  const kinds = (statements: Statement[]) => statements.map((s) => s.kind)

  it('writes each product by the app\'s own two statements, between two guards, then the settings', () => {
    const statements = statementsFor(planFill(rows()))
    expect(kinds(statements)).toEqual([...Array.from({ length: 7 }, () => ['lock', 'unset', 'write', 'landed'] as const).flat(), 'setting', 'setting'])
    const at = statements.findIndex((s) => s.kind === 'lock' && s.params[0] === 'p-harper')
    const [lock, unset, write, landed] = statements.slice(at, at + 4)
    expect(lock.text).toMatch(/select id from catalog_products where id = \$1 for update/)
    expect(lock.params).toEqual(['p-harper'])
    expect(unset.text).toContain(GUARD_MARK)
    expect(unset.params).toEqual(['p-harper'])
    expect(write.text).toMatch(/update catalog_products p set shipping = \$1::jsonb/)
    expect(write.params[0]).toBe(JSON.stringify(parcel(14, 26, 14, 50)))
    expect(write.params).toContain('p-harper')
    expect(landed.text).toContain(GUARD_MARK)
    expect(landed.params[0]).toBe('p-harper')
  })

  it('a setting is inserted only where no row is', () => {
    const setting = statementsFor(planFill(rows())).find((s) => s.kind === 'setting')!
    expect(setting.text).toMatch(/insert into settings \(key, value\) values \(\$1, \$2\) on conflict \(key\) do nothing/)
    expect(setting.params).toEqual(['local_delivery', JSON.stringify({ enabled: true, radiusMiles: 10, feeCents: 2000, freeFromCents: 25000 })])
  })

  it('has nothing to write once everything is set', () => {
    const before = rows()
    for (const product of before.products) product.shipping = parcel(10, 10, 10, 5)
    before.settings = ['local_delivery', 'shipping_handling']
    expect(statementsFor(planFill(before))).toEqual([])
  })
})

describe('isCopyLabel', () => {
  it('is the copy\'s own name with its eight characters, and nothing else', () => {
    expect(isCopyLabel(COPY_LABEL)).toBe(true)
    for (const other of ['ep-falling-dream', 'ep-falling-dream-a1b2c3d4-x', 'ep-falling-dreams-a1b2c3d4', 'xep-falling-dream-a1b2c3d4', 'ep-quiet-tests-z9y8x7w6', '']) expect(isCopyLabel(other)).toBe(false)
  })
})

describe('runFill', () => {
  function deps(before: FillRows = rows(), fail?: unknown): { build: () => FillDeps; written: Statement[][]; reads: number } {
    const state = { written: [] as Statement[][], reads: 0 }
    return Object.assign(state, {
      build: (): FillDeps => ({
        read: async () => {
          state.reads++
          return before
        },
        write: async (statements: Statement[]) => {
          if (fail !== undefined) throw fail
          state.written.push(statements)
          return statements.map((s) => (s.kind === 'setting' ? 1 : s.kind === 'write' ? 1 : 0))
        },
      }),
    })
  }
  const run = async (args: string[], env: { copy?: string; e2e?: string; given?: boolean }, d = deps()) => {
    const lines: string[] = []
    const code = await runFill(args, env, (line) => lines.push(line), d.build)
    return { code, lines, d }
  }

  it('a dry run reads, says the plan and writes nothing', async () => {
    const { code, lines, d } = await run([], { copy: COPY })
    expect(code).toBe(0)
    expect(d.written).toEqual([])
    expect(lines[0]).toBe(`Database: ${COPY_LABEL} (the copy)`)
    expect(lines).toContain('Dry run, nothing will be written.')
    expect(lines.at(-1)).toBe(`Dry run: nothing was written. Add --apply --host ${COPY_LABEL} to write.`)
  })

  it('never prints the address', async () => {
    const { lines } = await run([], { copy: COPY })
    expect(lines.join('\n')).not.toMatch(/example\.test|u:p@|postgres:/)
  })

  it('refuses any database that is not the copy, before anything is read', async () => {
    const d = deps()
    await expect(run([], { copy: E2E }, d)).rejects.toThrow('This is not the copy (ep-quiet-tests-z9y8x7w6). Nothing read.')
    await expect(run(['--apply', '--host', 'ep-quiet-tests-z9y8x7w6'], { copy: E2E }, d)).rejects.toThrow('This is not the copy')
    expect(d.reads).toBe(0)
  })

  it('refuses a connection given in the command: the copy\'s is read from .env.local alone', async () => {
    const d = deps()
    await expect(run([], { copy: COPY, given: true }, d)).rejects.toThrow('Give no DATABASE_URL in the command')
    expect(d.reads).toBe(0)
  })

  it('refuses a missing connection, an unknown word, and --apply without the label', async () => {
    await expect(run([], {})).rejects.toThrow('DATABASE_URL is missing')
    await expect(run(['--force'], { copy: COPY })).rejects.toThrow('Usage')
    await expect(run(['--apply'], { copy: COPY })).rejects.toThrow('--apply needs --host')
    await expect(run(['--apply', '--host', 'ep-other'], { copy: COPY })).rejects.toThrow('is not this database')
  })

  it('--apply with the copy\'s label writes every statement in one batch', async () => {
    const { code, lines, d } = await run(['--apply', '--host', COPY_LABEL], { copy: COPY })
    expect(code).toBe(0)
    expect(d.written).toHaveLength(1)
    expect(d.written[0]).toEqual(statementsFor(planFill(rows())))
    expect(lines).toContain('APPLY: this run writes to the database.')
    expect(lines.at(-1)).toBe('Wrote 7 products, 2 settings.')
  })

  it('--e2e goes to the tests\' own database, never the copy', async () => {
    const { code, lines, d } = await run(['--e2e', '--apply', '--host', 'ep-quiet-tests-z9y8x7w6'], { copy: COPY, e2e: E2E })
    expect(code).toBe(0)
    expect(lines[0]).toBe("Database: ep-quiet-tests-z9y8x7w6 (the tests' own)")
    expect(d.written).toHaveLength(1)
    await expect(run(['--e2e'], { copy: COPY, e2e: COPY })).rejects.toThrow("--e2e is for the tests' database, and this is the copy")
    await expect(run(['--e2e'], { copy: COPY })).rejects.toThrow("The tests' database is not set")
  })

  it('with nothing left it writes nothing, dry or not', async () => {
    const before = rows()
    for (const product of before.products) product.shipping = parcel(10, 10, 10, 5)
    before.settings = ['local_delivery', 'shipping_handling']
    const dry = await run([], { copy: COPY }, deps(before))
    expect(dry.lines.at(-1)).toBe('Dry run: nothing left to fill.')
    const applied = await run(['--apply', '--host', COPY_LABEL], { copy: COPY }, deps(before))
    expect(applied.lines.at(-1)).toBe('Nothing to write.')
    expect(applied.d.written).toEqual([])
  })

  it('a product saved by someone while it ran stops the whole batch, and says which', async () => {
    const error = new Error(`invalid input syntax for type integer: "${GUARD_MARK} p-harper"`)
    const { code, lines } = await run(['--apply', '--host', COPY_LABEL], { copy: COPY }, deps(rows(), error))
    expect(code).toBe(1)
    expect(lines).toContain('Product p-harper changed while this ran. Nothing was written: the batch rolled back.')
  })

  it('a failed batch says so without the database\'s own words', async () => {
    const error = Object.assign(new Error('connect to ep-falling-dream-a1b2c3d4.example.test failed for u:p'), { code: 'ECONNRESET' })
    const { code, lines } = await run(['--apply', '--host', COPY_LABEL], { copy: COPY }, deps(rows(), error))
    expect(code).toBe(1)
    expect(lines.join('\n')).toContain('The batch failed (ECONNRESET)')
    expect(lines.join('\n')).not.toMatch(/example\.test|u:p/)
  })

  it('a database that cannot be read says so and exits 1', async () => {
    const lines: string[] = []
    const code = await runFill([], { copy: COPY }, (line) => lines.push(line), () => ({ read: async () => Promise.reject(new Error('secret words')), write: async () => [] }))
    expect(code).toBe(1)
    expect(lines.join('\n')).toContain('The database could not be read')
    expect(lines.join('\n')).not.toContain('secret words')
  })
})
