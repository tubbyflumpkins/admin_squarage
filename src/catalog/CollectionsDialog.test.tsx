import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { saveCollection } from './actions'
import CollectionsDialog from './CollectionsDialog'

// The actions are stood in: nothing leaves the page
vi.mock('./actions', () => ({ saveCollection: vi.fn(), moveCollection: vi.fn(), deleteCollection: vi.fn() }))

afterEach(() => vi.clearAllMocks())

async function addRow() {
  render(
    <ToastProvider>
      <CollectionsDialog collections={[]} />
    </ToastProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Collections' }))
  return screen.getByRole('dialog', { name: 'Collections' })
}

test('a name of only symbols makes no address: the add row says to use letters or numbers, never to give an address', async () => {
  // The action's own answer for an empty handle
  vi.mocked(saveCollection).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { handle: 'Give it an address.' } })
  const dialog = await addRow()
  await userEvent.type(within(dialog).getByLabelText('New collection'), '★')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
  expect(saveCollection).toHaveBeenCalledWith({ title: '★', handle: '' })
  expect(within(dialog).getByText('Use letters or numbers in the name.')).toBeInTheDocument()
  expect(within(dialog).queryByText('Give it an address.')).toBeNull()
})

test('a name that makes an address keeps the action\'s own words for it', async () => {
  vi.mocked(saveCollection).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { handle: 'That address is taken.' } })
  const dialog = await addRow()
  await userEvent.type(within(dialog).getByLabelText('New collection'), 'Warped')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
  expect(within(dialog).getByText('That address is taken.')).toBeInTheDocument()
})
