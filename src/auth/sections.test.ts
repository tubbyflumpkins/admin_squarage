import { SECTIONS, canSee } from './sections'

test('admin sees everything', () => SECTIONS.forEach((s) => expect(canSee('admin', s)).toBe(true)))
test('creator sees Home, Projects and Calendar only', () =>
  expect(SECTIONS.filter((s) => canSee('creator', s))).toEqual(['home', 'projects', 'calendar']))
