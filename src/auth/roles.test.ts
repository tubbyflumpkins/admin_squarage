import * as credentials from './credentials'
import { roleOf } from './roles'

test('roles.ts holds roleOf, and credentials.ts still hands it on', () => {
  expect(roleOf('admin')).toBe('admin')
  expect(roleOf('user')).toBe('creator')
  expect(credentials.roleOf).toBe(roleOf)
})
