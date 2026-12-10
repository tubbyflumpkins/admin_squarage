import { render, screen } from '@testing-library/react'
import { redirect } from 'next/navigation'
import { getSessionUser } from '@/auth/access'
import LoginPage from './page'

vi.mock('@/auth/access', () => ({ getSessionUser: vi.fn() }))
vi.mock('next-auth/react', () => ({ signIn: vi.fn() }))

const visit = (callbackUrl?: string, query: Record<string, string | string[]> = {}) =>
  LoginPage({ searchParams: Promise.resolve({ ...(callbackUrl ? { callbackUrl } : {}), ...query }) })

// jsdom has no ResizeObserver; the page's logo measures itself with one
beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} }))
afterEach(() => vi.unstubAllGlobals())

const CHANGED = 'Password changed. Sign in with the new one.'

test('after a password change the page says so, in its own words', async () => {
  vi.mocked(getSessionUser).mockResolvedValue(null)
  render(await visit(undefined, { password: 'changed' }))
  expect(screen.getByText(CHANGED)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
})

test('any other value of the flag says nothing, and nothing from the address is shown', async () => {
  vi.mocked(getSessionUser).mockResolvedValue(null)
  for (const password of ['Changed', 'changed ', 'Your account is locked', ['changed', 'changed']]) {
    const { container, unmount } = render(await visit(undefined, { password }))
    expect(screen.queryByText(CHANGED)).toBeNull()
    expect(container.textContent).not.toContain('locked')
    unmount()
  }
  render(await visit())
  expect(screen.queryByText(CHANGED)).toBeNull()
})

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

test('a token the session read refuses (cut off by a password change, or its row gone) shows the form, so it never loops', async () => {
  // getSessionUser is the read requireSection uses: a token it refuses on a page is sent here, and here it is
  // signed out too, never sent back on
  vi.mocked(getSessionUser).mockResolvedValue(null)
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
