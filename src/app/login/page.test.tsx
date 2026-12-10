import { redirect } from 'next/navigation'
import { getSessionUser } from '@/auth/access'
import LoginPage from './page'

vi.mock('@/auth/access', () => ({ getSessionUser: vi.fn() }))

const visit = (callbackUrl?: string) => LoginPage({ searchParams: Promise.resolve(callbackUrl ? { callbackUrl } : {}) })

/** What Next throws for its own control flow (a redirect, a bailout to dynamic rendering). */
function nextsOwn(): unknown {
  try {
    redirect('/somewhere')
  } catch (thrown) {
    return thrown
  }
}

test('a row that cannot be read shows the form, as for anyone signed out', async () => {
  vi.mocked(getSessionUser).mockRejectedValue(new Error('the database is down'))
  expect(await visit('/projects')).toBeTruthy()
})

test("Next's own control flow from the session read is thrown on, never taken for signed out", async () => {
  const own = nextsOwn()
  vi.mocked(getSessionUser).mockRejectedValue(own)
  await expect(visit('/projects')).rejects.toBe(own)
})

test('a real user goes on to the page asked for', async () => {
  vi.mocked(getSessionUser).mockResolvedValue({ id: 'u1', email: 'a@b.c', name: 'A', role: 'admin' })
  await expect(visit('/projects')).rejects.toMatchObject({ digest: expect.stringContaining('/projects') })
})
