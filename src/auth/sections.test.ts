import { SECTIONS, canSee } from './sections'

test('admin sees everything', () => SECTIONS.forEach((s) => expect(canSee('admin', s)).toBe(true)))
test('creator sees Home, Projects, Calendar and their own account only', () =>
  expect(SECTIONS.filter((s) => canSee('creator', s))).toEqual(['home', 'projects', 'calendar', 'account']))
test('the account section is everyone\'s', () => {
  expect(SECTIONS).toContain('account')
  expect(canSee('admin', 'account')).toBe(true)
  expect(canSee('creator', 'account')).toBe(true)
})

test('the emails section is the admin\'s alone', () => {
  expect(SECTIONS).toContain('emails')
  expect(canSee('admin', 'emails')).toBe(true)
  expect(canSee('creator', 'emails')).toBe(false)
})
