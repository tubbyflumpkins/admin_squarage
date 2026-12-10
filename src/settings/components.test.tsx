import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { signOut } from 'next-auth/react'
import { ToastProvider } from '@/kit/Toast'
import { changeOwnPassword } from './actions'
import PasswordForm from './PasswordForm'
import type { UserSummary } from './queries'
import UsersCard from './UsersCard'

vi.mock('next-auth/react', () => ({ signOut: vi.fn() }))
vi.mock('./actions', () => ({ addUser: vi.fn(), setUserRole: vi.fn(), resetUserPassword: vi.fn(), saveLeadTime: vi.fn(), changeOwnPassword: vi.fn() }))

afterEach(() => vi.clearAllMocks())

// A form holding a password field posts, so a submit before the page hydrates never puts a password in the address
const methodOf = (field: HTMLElement) => field.closest('form')?.getAttribute('method')

test('the change-password form posts', () => {
  render(<PasswordForm />)
  expect(methodOf(screen.getByLabelText('Current password'))).toBe('post')
})

test('"New again" is checked here and never sent', async () => {
  vi.mocked(changeOwnPassword).mockResolvedValue({ ok: true, data: undefined })
  render(<PasswordForm />)
  await userEvent.type(screen.getByLabelText('Current password'), 'fake-current-1')
  await userEvent.type(screen.getByLabelText('New password'), 'fake-new-one-1')
  await userEvent.type(screen.getByLabelText('New again'), 'fake-new-one-2')
  await userEvent.click(screen.getByRole('button', { name: 'Change password' }))
  expect(await screen.findByText('The two new passwords differ.')).toBeInTheDocument()
  expect(changeOwnPassword).not.toHaveBeenCalled()
  await userEvent.clear(screen.getByLabelText('New again'))
  await userEvent.type(screen.getByLabelText('New again'), 'fake-new-one-1')
  await userEvent.click(screen.getByRole('button', { name: 'Change password' }))
  expect(vi.mocked(changeOwnPassword).mock.calls).toEqual([[{ current: 'fake-current-1', next: 'fake-new-one-1' }]])
})

test('a changed password signs you out, to the sign-in page saying so', async () => {
  vi.mocked(changeOwnPassword).mockResolvedValue({ ok: true, data: undefined })
  render(<PasswordForm />)
  await userEvent.type(screen.getByLabelText('Current password'), 'fake-current-1')
  await userEvent.type(screen.getByLabelText('New password'), 'fake-new-one-1')
  await userEvent.type(screen.getByLabelText('New again'), 'fake-new-one-1')
  await userEvent.click(screen.getByRole('button', { name: 'Change password' }))
  await vi.waitFor(() => expect(vi.mocked(signOut).mock.calls).toEqual([[{ callbackUrl: '/login?password=changed' }]]))
})

test('a refused change does not sign you out', async () => {
  vi.mocked(changeOwnPassword).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { current: 'That is not your current password.' } })
  render(<PasswordForm />)
  await userEvent.type(screen.getByLabelText('Current password'), 'fake-current-1')
  await userEvent.type(screen.getByLabelText('New password'), 'fake-new-one-1')
  await userEvent.type(screen.getByLabelText('New again'), 'fake-new-one-1')
  await userEvent.click(screen.getByRole('button', { name: 'Change password' }))
  expect(await screen.findByText('That is not your current password.')).toBeInTheDocument()
  expect(signOut).not.toHaveBeenCalled()
})

const people: UserSummary[] = [
  { id: 'me', name: 'Dylan', email: 'd@example.com', role: 'admin', createdAt: '2025-01-01T00:00:00.000Z' },
  { id: 'm', name: 'Mateo', email: 'm@example.com', role: 'creator', createdAt: '2025-01-01T00:00:00.000Z' },
]

test('the Add user and Reset password forms post', async () => {
  render(
    <ToastProvider>
      <UsersCard users={people} me="me" />
    </ToastProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Add user' }))
  expect(methodOf(screen.getByLabelText('Password'))).toBe('post')
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

  await userEvent.click(screen.getByRole('button', { name: 'More actions for Mateo' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Reset password' }))
  expect(methodOf(screen.getByLabelText('New password'))).toBe('post')
})

test("your own row offers only Change password, to /account", async () => {
  render(
    <ToastProvider>
      <UsersCard users={people} me="me" />
    </ToastProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'More actions for Dylan' }))
  const items = screen.getAllByRole('menuitem')
  expect(items.map((item) => item.textContent)).toEqual(['Change password'])
  expect(items[0]).toHaveAttribute('href', '/account')
})
