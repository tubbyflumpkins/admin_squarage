import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { removeLink } from './actions'
import LinksCard from './LinksCard'

vi.mock('./actions', () => ({ addLink: vi.fn(), updateLink: vi.fn(), moveLink: vi.fn(), removeLink: vi.fn() }))

afterEach(() => vi.clearAllMocks())

const links = [
  { id: 'l1', name: 'Drive', url: 'https://drive.example.com', faviconUrl: null },
  { id: 'l2', name: 'Bank', url: 'https://bank.example.com', faviconUrl: null },
]

async function chooseRemove(name: string) {
  render(
    <ToastProvider>
      <LinksCard links={links} />
    </ToastProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: `Link actions: ${name}` }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
  return screen.getByRole('dialog', { name: 'Remove this link?' })
}

test("a row's Remove asks first, naming the link, and removes nothing until it is confirmed", async () => {
  const dialog = await chooseRemove('Drive')
  expect(removeLink).not.toHaveBeenCalled()
  expect(within(dialog).getByText(/Drive/)).toBeInTheDocument()
  expect(screen.getByRole('link', { name: /^Drive/ })).toBeInTheDocument()
})

test('Cancel keeps the link', async () => {
  const dialog = await chooseRemove('Drive')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(removeLink).not.toHaveBeenCalled()
})

test('Remove in the dialog removes it and closes', async () => {
  vi.mocked(removeLink).mockResolvedValue({ ok: true, data: undefined })
  const dialog = await chooseRemove('Bank')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
  expect(removeLink).toHaveBeenCalledWith({ id: 'l2' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('a failed remove says so in the dialog and keeps it open', async () => {
  vi.mocked(removeLink).mockResolvedValue({ ok: false, message: 'You cannot do that.' })
  const dialog = await chooseRemove('Bank')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('You cannot do that.')
  expect(screen.getByRole('dialog', { name: 'Remove this link?' })).toBe(dialog)
})

test('while the remove is on its way, Escape and Cancel keep the dialog, so a failure shows in it', async () => {
  let answer!: (result: { ok: false; message: string }) => void
  vi.mocked(removeLink).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  const dialog = await chooseRemove('Drive')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
  await userEvent.keyboard('{Escape}')
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
  expect(screen.getByRole('dialog', { name: 'Remove this link?' })).toBeInTheDocument()
  await act(async () => answer({ ok: false, message: 'You cannot do that.' }))
  expect(within(screen.getByRole('dialog', { name: 'Remove this link?' })).getByRole('alert')).toHaveTextContent('You cannot do that.')
})
