// @vitest-environment node
import { NextRequest } from 'next/server'
import { getToken } from 'next-auth/jwt'
import { middleware } from './middleware'

vi.mock('next-auth/jwt', () => ({ getToken: vi.fn() }))

const SITE = 'https://admin.example'
const request = (path: string) => new NextRequest(new URL(path, SITE))
const signedIn = () => vi.mocked(getToken).mockResolvedValue({ id: 'u1', role: 'admin' })

afterEach(() => vi.mocked(getToken).mockReset())

test('a signed-in visit to /login with a dot-segment callback stays on the site', async () => {
  signedIn()
  const res = await middleware(request('/login?callbackUrl=/.//evil.example'))
  expect(res.status).toBe(307)
  expect(res.headers.get('location')).toBe(`${SITE}/`)
})
