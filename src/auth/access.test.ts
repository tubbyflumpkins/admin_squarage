import { getServerSession } from 'next-auth'
import { redirect } from 'next/navigation'
import { AccessError, SECTIONS, canSee, getSessionUser, refusal, requireSection, requireSectionForAction } from './access'

vi.mock('next-auth', () => ({ getServerSession: vi.fn() }))
// Like the real one, redirect throws, so nothing after it runs
vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`)
  }),
}))
vi.mock('./options', () => ({ authOptions: {} }))

const session = (user: Record<string, unknown> | undefined) => vi.mocked(getServerSession).mockResolvedValue(user ? { user, expires: '' } : null)

afterEach(() => vi.clearAllMocks())

test('access.ts still hands on SECTIONS and canSee', () => {
  expect(SECTIONS).toContain('kit')
  expect(canSee('creator', 'calendar')).toBe(true)
})

test('no session, or a session with no id, is signed out', async () => {
  session(undefined)
  expect(await getSessionUser()).toBeNull()
  session({ email: 'a@b.c', role: 'admin' })
  expect(await getSessionUser()).toBeNull()
  session({ id: '', email: 'a@b.c', role: 'admin' })
  expect(await getSessionUser()).toBeNull()
})

test('a foreign or old role is read through roleOf', async () => {
  session({ id: 'u1', email: 'a@b.c', name: 'A', role: 'user' })
  expect((await getSessionUser())!.role).toBe('creator')
  session({ id: 'u1', email: 'a@b.c', name: 'A' })
  expect((await getSessionUser())!.role).toBe('creator')
  session({ id: 'u1', email: 'a@b.c', name: 'A', role: 'admin' })
  expect(await getSessionUser()).toEqual({ id: 'u1', email: 'a@b.c', name: 'A', role: 'admin' })
})

test('requireSection sends a signed-out visitor to /login', async () => {
  session(undefined)
  await expect(requireSection('home')).rejects.toThrow('redirect:/login')
  expect(redirect).toHaveBeenCalledWith('/login')
})

test('requireSection sends a creator away from an admin section to home', async () => {
  session({ id: 'u1', email: 'a@b.c', name: 'A', role: 'creator' })
  await expect(requireSection('orders')).rejects.toThrow('redirect:/')
  expect(redirect).toHaveBeenCalledWith('/')
})

test('requireSection hands back a user who may see the section', async () => {
  session({ id: 'u1', email: 'a@b.c', name: 'A', role: 'creator' })
  expect(await requireSection('projects')).toMatchObject({ id: 'u1', role: 'creator' })
  session({ id: 'u2', email: 'b@b.c', name: 'B', role: 'admin' })
  expect(await requireSection('settings')).toMatchObject({ id: 'u2', role: 'admin' })
  expect(redirect).not.toHaveBeenCalled()
})

test('requireSectionForAction refuses a signed-out caller with 401, and never redirects', async () => {
  session(undefined)
  const error = await requireSectionForAction('orders').catch((e: unknown) => e)
  expect(error).toBeInstanceOf(AccessError)
  expect(error).toMatchObject({ status: 401 })
  expect(redirect).not.toHaveBeenCalled()
})

test('requireSectionForAction refuses a role that may not see the section with 403', async () => {
  session({ id: 'u1', email: 'a@b.c', name: 'A', role: 'creator' })
  const error = await requireSectionForAction('orders').catch((e: unknown) => e)
  expect(error).toBeInstanceOf(AccessError)
  expect(error).toMatchObject({ status: 403 })
  expect((error as Error).message).not.toMatch(/creator|orders|a@b\.c/)
  expect(redirect).not.toHaveBeenCalled()
})

test('requireSectionForAction hands back a user who may see the section', async () => {
  session({ id: 'u1', email: 'a@b.c', name: 'A', role: 'creator' })
  expect(await requireSectionForAction('calendar')).toMatchObject({ id: 'u1', role: 'creator' })
  session({ id: 'u2', email: 'b@b.c', name: 'B', role: 'admin' })
  expect(await requireSectionForAction('orders')).toMatchObject({ id: 'u2', role: 'admin' })
})

test('refusal turns an AccessError into a JSON answer, and anything else into null', async () => {
  const unauthorized = refusal(new AccessError(401))!
  expect(unauthorized.status).toBe(401)
  expect(await unauthorized.json()).toEqual({ error: expect.any(String) })
  const forbidden = refusal(new AccessError(403))!
  expect(forbidden.status).toBe(403)
  expect(await forbidden.json()).toEqual({ error: expect.any(String) })
  expect(refusal(new Error('boom'))).toBeNull()
  expect(refusal('nope')).toBeNull()
})
