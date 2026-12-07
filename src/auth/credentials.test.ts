import bcrypt from 'bcryptjs'
import { normalizeEmail, roleOf, verifyCredentials, type UserRecord } from './credentials'

let hash = ''
beforeAll(async () => {
  hash = await bcrypt.hash('secret', 4)
})

const user = (role: string): UserRecord => ({ id: 'u1', email: 'thomas@squarage.com', name: 'Thomas', password: hash, role })
const find = (u: UserRecord | null) => vi.fn(async () => u)

test('the right password signs in', async () =>
  expect(await verifyCredentials('thomas@squarage.com', 'secret', find(user('admin')))).toEqual({
    id: 'u1',
    email: 'thomas@squarage.com',
    name: 'Thomas',
    role: 'admin',
  }))

test('capitals and stray spaces in the email still sign in', async () => {
  const f = find(user('admin'))
  expect(await verifyCredentials('  Thomas@Squarage.com ', 'secret', f)).not.toBeNull()
  expect(f).toHaveBeenCalledWith('thomas@squarage.com')
})

test('a wrong password, an unknown email and empty fields are refused', async () => {
  expect(await verifyCredentials('thomas@squarage.com', 'nope', find(user('admin')))).toBeNull()
  expect(await verifyCredentials('x@y.com', 'secret', find(null))).toBeNull()
  expect(await verifyCredentials('', 'secret', find(user('admin')))).toBeNull()
  expect(await verifyCredentials('thomas@squarage.com', '', find(user('admin')))).toBeNull()
})

test('an old role value gets the least access', async () => {
  expect((await verifyCredentials('thomas@squarage.com', 'secret', find(user('user'))))!.role).toBe('creator')
  expect(roleOf('')).toBe('creator')
  expect(roleOf('ADMIN')).toBe('creator')
})

test('roleOf keeps admin, and normalizeEmail trims and lowers', () => {
  expect(roleOf('admin')).toBe('admin')
  expect(roleOf(' admin')).toBe('creator')
  expect(normalizeEmail('  Thomas@Squarage.COM\t')).toBe('thomas@squarage.com')
})

test('an unknown email still costs one bcrypt comparison', async () => {
  const compare = vi.spyOn(bcrypt, 'compare')
  try {
    expect(await verifyCredentials('nobody@squarage.com', 'secret', find(null))).toBeNull()
    expect(compare).toHaveBeenCalledTimes(1)
  } finally {
    compare.mockRestore()
  }
})

test('a lookup that throws is a refusal, not an error', async () => {
  const broken = vi.fn(async (): Promise<UserRecord | null> => {
    throw new Error('database unreachable')
  })
  expect(await verifyCredentials('thomas@squarage.com', 'secret', broken)).toBeNull()
})

test('a lookup that throws logs one fixed line, with no email and no error', async () => {
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const broken = vi.fn(async (): Promise<UserRecord | null> => {
      throw new Error('database unreachable at postgres://secret')
    })
    await verifyCredentials('thomas@squarage.com', 'secret', broken)
    expect(err.mock.calls).toEqual([['Sign-in: the user lookup failed']])
  } finally {
    err.mockRestore()
  }
})

test('a refused or accepted sign-in logs nothing', async () => {
  const err = vi.spyOn(console, 'error')
  try {
    await verifyCredentials('thomas@squarage.com', 'nope', find(user('admin')))
    await verifyCredentials('thomas@squarage.com', 'secret', find(user('admin')))
    await verifyCredentials('x@y.com', 'secret', find(null))
    expect(err).not.toHaveBeenCalled()
  } finally {
    err.mockRestore()
  }
})

test('a stored password that is not a bcrypt hash is refused', async () => {
  const bad = { ...user('admin'), password: 'plain-text' }
  expect(await verifyCredentials('thomas@squarage.com', 'plain-text', find(bad))).toBeNull()
})
