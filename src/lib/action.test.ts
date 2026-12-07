import { z } from 'zod'
import { AccessError } from '@/auth/access'
import { failureOf } from './action'

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
vi.mock('@/auth/options', () => ({ authOptions: {} }))
vi.mock('@/db', () => ({ db: null }))

afterEach(() => vi.restoreAllMocks())

test('signed out', () => expect(failureOf(new AccessError(401))).toEqual({ ok: false, message: 'You are signed out. Sign in again.' }))

test('a role that may not', () => expect(failureOf(new AccessError(403))).toEqual({ ok: false, message: 'You cannot do that.' }))

test('a ZodError marks each field by its first path segment, first message wins', () => {
  const schema = z.object({ title: z.string().min(1, 'Add a title.'), links: z.array(z.object({ url: z.string().min(1, 'Add an address.') })) })
  const parsed = schema.safeParse({ title: '', links: [{ url: '' }] })
  expect(parsed.success).toBe(false)
  expect(failureOf(parsed.error)).toEqual({ ok: false, message: 'Check the marked fields.', fields: { title: 'Add a title.', links: 'Add an address.' } })
  const twice = z.object({ code: z.string().min(3, 'Too short.').regex(/^\d+$/, 'Digits only.') }).safeParse({ code: 'ab' })
  expect(twice.error!.issues).toHaveLength(2)
  expect(failureOf(twice.error)).toEqual({ ok: false, message: 'Check the marked fields.', fields: { code: 'Too short.' } })
})

test('anything else is logged and never shown', () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const error = new Error('connection to db.internal refused')
  const result = failureOf(error)
  expect(result).toEqual({ ok: false, message: 'That did not save. Try again.' })
  expect(log).toHaveBeenCalledWith(error)
  expect(failureOf('a string')).toEqual({ ok: false, message: 'That did not save. Try again.' })
})
