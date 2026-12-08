import { MAX_PASSWORD_BYTES, MIN_PASSWORD_LENGTH, passwordProblem, roleChangeProblem } from './users'

test('an actor changing their own role is refused, either way', () => {
  for (const newRole of ['admin', 'creator'] as const) {
    expect(roleChangeProblem({ actorId: 'a', targetId: 'a', newRole, admins: ['a', 'b'] })).toBe('You cannot change your own role.')
  }
})

test('demoting the only admin is refused', () => {
  expect(roleChangeProblem({ actorId: 'b', targetId: 'a', newRole: 'creator', admins: ['a'] })).toBe('There has to be one admin.')
})

test('demoting one of two admins is allowed', () => {
  expect(roleChangeProblem({ actorId: 'b', targetId: 'a', newRole: 'creator', admins: ['a', 'b'] })).toBeNull()
})

test('promoting is always allowed, and a creator made creator again leaves the admins as they are', () => {
  expect(roleChangeProblem({ actorId: 'a', targetId: 'c', newRole: 'admin', admins: ['a'] })).toBeNull()
  expect(roleChangeProblem({ actorId: 'a', targetId: 'c', newRole: 'admin', admins: [] })).toBeNull()
  expect(roleChangeProblem({ actorId: 'a', targetId: 'c', newRole: 'creator', admins: ['a'] })).toBeNull()
})

test('a 9-character password is refused, 10 is enough', () => {
  expect(MIN_PASSWORD_LENGTH).toBe(10)
  expect(passwordProblem('123456789')).toBe('Use at least 10 characters.')
  expect(passwordProblem('')).toBe('Use at least 10 characters.')
  expect(passwordProblem('1234567890')).toBeNull()
})

test('characters are counted as a person sees them, not as UTF-16 units', () => {
  // Nine emoji are 18 UTF-16 units but nine characters
  expect(passwordProblem('🙂'.repeat(9))).toBe('Use at least 10 characters.')
})

test('more than 72 bytes in UTF-8 is refused: bcrypt ignores everything after them', () => {
  expect(MAX_PASSWORD_BYTES).toBe(72)
  expect(passwordProblem('a'.repeat(72))).toBeNull()
  expect(passwordProblem('a'.repeat(73))).toMatch(/too long/)
  // 25 characters of 3 bytes each are 75 bytes
  expect(passwordProblem('€'.repeat(25))).toMatch(/too long/)
  expect(passwordProblem('€'.repeat(24))).toBeNull()
})

test('a refusal never repeats the password', () => {
  for (const password of ['short', 'x'.repeat(100)]) expect(passwordProblem(password)).not.toContain(password)
})
