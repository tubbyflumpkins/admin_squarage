import { getToken } from 'next-auth/jwt'

// React's cache only remembers inside a server request; here a stand-in remembers for the whole test
const memo = vi.hoisted(() => ({ cleared: [] as (() => void)[] }))
vi.mock('react', async (original) => {
  const react = await original<typeof import('react')>()
  return {
    ...react,
    cache: <A extends unknown[], R>(fn: (...args: A) => R) => {
      let held: { value: R } | null = null
      memo.cleared.push(() => {
        held = null
      })
      return (...args: A) => (held ??= { value: fn(...args) }).value
    },
  }
})
vi.mock('next-auth/jwt', () => ({ getToken: vi.fn() }))
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ getAll: () => [] }) }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
const reads = vi.hoisted(() => ({ count: 0 }))
vi.mock('@/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        leftJoin: () => ({
          where: () => ({
            limit: async () => {
              reads.count++
              return [{ id: 'u1', email: 'a@b.c', name: 'A', role: 'admin', password: 'stand-in', cutoffUser: null }]
            },
          }),
        }),
      }),
    }),
  },
}))

afterEach(() => memo.cleared.forEach((clear) => clear()))

test('one request reads the session and the user row once, however many times the layout and the page ask', async () => {
  const { getSessionUser, requireSection } = await import('./access')
  vi.stubEnv('NEXTAUTH_SECRET', 'test-signing-secret')
  vi.mocked(getToken).mockResolvedValue({ id: 'u1', role: 'admin' })
  await getSessionUser()
  await requireSection('orders')
  await getSessionUser()
  expect(getToken).toHaveBeenCalledTimes(1)
  expect(reads.count).toBe(1)
})
