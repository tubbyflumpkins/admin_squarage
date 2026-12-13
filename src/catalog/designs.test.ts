import { LABS_DESIGN_URL, designKind, designMeta, designsMatching, kindLabel, presetRef, savedThumbUrl, type DesignRef } from './designs'

test('designKind: a preset- id is a preset, anything else a saved design', () => {
  expect(designKind('preset-console')).toBe('preset')
  expect(designKind('design-1765000000000')).toBe('saved')
  expect(designKind('design-1765000000000-ab12')).toBe('saved')
})

test("labs' Design page", () => {
  expect(LABS_DESIGN_URL).toBe('https://labs.squarage.com/design')
})

test("a preset's drawing is its committed file, or none; a saved one's is its route", () => {
  const preset = { id: 'preset-console', name: 'Console', collection: 'warped', variant: 'console', shelfType: 'flat' }
  expect(presetRef({ ...preset, thumb: true })).toEqual({ id: 'preset-console', kind: 'preset', name: 'Console', collection: 'warped', variant: 'console', thumbUrl: '/presets/preset-console.svg' })
  expect(presetRef({ ...preset, thumb: false }).thumbUrl).toBeNull()
  expect(savedThumbUrl('design-17')).toBe('/products/designs/design-17/thumb')
  expect(savedThumbUrl('design 1/..')).toBe('/products/designs/design%201%2F../thumb')
})

test('kindLabel', () => {
  expect(kindLabel('preset')).toBe('Preset')
  expect(kindLabel('saved')).toBe('Saved design')
})

test('designMeta: the collection, then the kind', () => {
  expect(designMeta({ kind: 'preset', collection: 'warped' })).toBe('Warped · Preset')
  expect(designMeta({ kind: 'saved', collection: 'pose' })).toBe('Pose · Saved design')
  expect(designMeta({ kind: 'saved', collection: '' })).toBe('Saved design')
})

test('designsMatching: the name without case, trimmed, then the kind, in their order', () => {
  const ref = (id: string, name: string, kind: DesignRef['kind']): DesignRef => ({ id, kind, name, collection: 'warped', variant: null, thumbUrl: null })
  const designs = [ref('preset-a', 'Tall Corner', 'preset'), ref('design-1', 'Corner desk', 'saved'), ref('preset-b', 'Console', 'preset')]
  const ids = (list: DesignRef[]) => list.map((d) => d.id)
  expect(ids(designsMatching(designs, '', 'all'))).toEqual(['preset-a', 'design-1', 'preset-b'])
  expect(ids(designsMatching(designs, '  CORNER ', 'all'))).toEqual(['preset-a', 'design-1'])
  expect(ids(designsMatching(designs, 'corner', 'preset'))).toEqual(['preset-a'])
  expect(ids(designsMatching(designs, '', 'saved'))).toEqual(['design-1'])
  expect(ids(designsMatching(designs, 'nothing', 'all'))).toEqual([])
})
