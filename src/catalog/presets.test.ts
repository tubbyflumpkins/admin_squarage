import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { PRESETS, manifestOf } from './presets'

const design = (id: string, more: { svgPreview?: string; variant?: string } = {}) => ({ id, name: `Name of ${id}`, collection: 'warped', shelfType: 'flat', ...more })

test('manifestOf keeps each preset in order with its id, name, collection, variant and shelf type, and its thumbnail apart', () => {
  // labs' objects carry more (params, dates): none of it is kept
  const labsPreset = { ...design('preset-a', { svgPreview: '<svg>a</svg>', variant: 'standard' }), params: { width: 30 }, createdAt: 0 }
  const { presets, thumbs } = manifestOf([labsPreset, design('preset-b', { svgPreview: '<svg>b</svg>' })])
  expect(presets).toEqual([
    { id: 'preset-a', name: 'Name of preset-a', collection: 'warped', variant: 'standard', shelfType: 'flat', thumb: true },
    { id: 'preset-b', name: 'Name of preset-b', collection: 'warped', variant: null, shelfType: 'flat', thumb: true },
  ])
  expect(thumbs).toEqual([
    { id: 'preset-a', svg: '<svg>a</svg>' },
    { id: 'preset-b', svg: '<svg>b</svg>' },
  ])
})

test('a preset with no svgPreview (or an empty one) has thumb: false and no thumbnail', () => {
  const { presets, thumbs } = manifestOf([design('preset-a'), design('preset-b', { svgPreview: '' }), design('preset-c', { svgPreview: '<svg/>' })])
  expect(presets.map((p) => [p.id, p.thumb])).toEqual([
    ['preset-a', false],
    ['preset-b', false],
    ['preset-c', true],
  ])
  expect(thumbs.map((t) => t.id)).toEqual(['preset-c'])
})

test('a design with no collection is in none', () => {
  const { presets } = manifestOf([{ id: 'preset-a', name: 'A', shelfType: 'flat' }])
  expect(presets[0]).toMatchObject({ collection: '', variant: null })
})

test('two presets sharing an id throw, as does an id that is not a preset id or would not be a safe file name', () => {
  expect(() => manifestOf([design('preset-a'), design('preset-a')])).toThrow('preset-a')
  expect(() => manifestOf([design('design-1')])).toThrow()
  expect(() => manifestOf([design('preset-../x')])).toThrow()
})

test('the committed manifest: ids unique, all presets, and a thumbnail file for exactly the presets with thumb: true', () => {
  expect(PRESETS.length).toBeGreaterThan(0)
  expect(new Set(PRESETS.map((p) => p.id)).size).toBe(PRESETS.length)
  for (const preset of PRESETS) expect(preset.id).toMatch(/^preset-[a-z0-9-]+$/)
  const files = readdirSync(resolve('public/presets')).sort()
  expect(files).toEqual(
    PRESETS.filter((p) => p.thumb)
      .map((p) => `${p.id}.svg`)
      .sort(),
  )
})
