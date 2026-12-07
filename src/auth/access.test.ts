import { SECTIONS, canSee } from './access'

// canSee needs nothing; this only keeps the import from building a database client
vi.mock('@/db', () => ({ db: null }))

test('admin sees everything', () => SECTIONS.forEach((s) => expect(canSee('admin', s)).toBe(true)))
test('creator sees Home, Projects and Calendar only', () =>
  expect(SECTIONS.filter((s) => canSee('creator', s))).toEqual(['home', 'projects', 'calendar']))
