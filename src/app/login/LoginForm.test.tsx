import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { signIn } from 'next-auth/react'
import { navigate } from './navigate'
import LoginForm from './LoginForm'

vi.mock('next-auth/react', () => ({ signIn: vi.fn() }))
vi.mock('./navigate', () => ({ navigate: vi.fn() }))

afterEach(() => vi.clearAllMocks())

async function submit(callbackUrl = '/orders') {
  render(<LoginForm callbackUrl={callbackUrl} />)
  await userEvent.type(screen.getByLabelText('Email'), 'a@example.com')
  await userEvent.type(screen.getByLabelText('Password'), 'secret')
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
}

test('a refused sign-in says wrong email or password', async () => {
  vi.mocked(signIn).mockResolvedValue({ ok: false, error: 'CredentialsSignin', status: 401, url: null, code: undefined } as never)
  await submit()
  expect(await screen.findByRole('alert')).toHaveTextContent('Wrong email or password.')
  expect(navigate).not.toHaveBeenCalled()
})

test('a request that fails says the server could not be reached', async () => {
  vi.mocked(signIn).mockRejectedValue(new TypeError('Failed to fetch'))
  await submit()
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not reach the server. Try again.')
  expect(navigate).not.toHaveBeenCalled()
})

test('a sign-in goes on to the page asked for', async () => {
  vi.mocked(signIn).mockResolvedValue({ ok: true, error: null, status: 200, url: '/', code: undefined } as never)
  await submit('/orders?tab=open')
  expect(navigate).toHaveBeenCalledWith('/orders?tab=open')
})

test.each(['//evil.example', '/.//evil.example', 'https://evil.example/'])('a hostile callbackUrl prop (%s) goes home', async (hostile) => {
  vi.mocked(signIn).mockResolvedValue({ ok: true, error: null, status: 200, url: '/', code: undefined } as never)
  await submit(hostile)
  expect(navigate).toHaveBeenCalledWith('/')
})
