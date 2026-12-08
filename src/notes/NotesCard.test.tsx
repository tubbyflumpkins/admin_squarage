import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { addNote, saveNote } from './actions'
import NotesCard from './NotesCard'

vi.mock('./actions', () => ({ addNote: vi.fn(), saveNote: vi.fn(), deleteNote: vi.fn() }))

afterEach(() => vi.clearAllMocks())

const notes = [
  { id: 'n1', title: 'Fairs', content: 'Booth 12.' },
  { id: 'n2', title: '  ', content: '' },
]

async function openFairs() {
  render(<NotesCard notes={notes} />)
  await userEvent.click(screen.getByRole('button', { name: 'Fairs' }))
  return screen.getByRole('dialog', { name: 'Fairs' })
}

test("an open note's dialog is named by its title, or Note when it has none", async () => {
  await openFairs()
  await userEvent.keyboard('{Escape}')
  await userEvent.click(screen.getAllByRole('button').find((b) => b.textContent === '  ')!)
  expect(screen.getByRole('dialog', { name: 'Note' })).toBeInTheDocument()
})

test('Escape with nothing changed closes the note', async () => {
  await openFairs()
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('Escape with changes keeps the note open with its text, and says so; Discard closes without saving', async () => {
  const dialog = await openFairs()
  await userEvent.type(screen.getByLabelText('Note'), ' Load-in at 8.')
  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('dialog', { name: 'Fairs' })).toBe(dialog)
  expect(screen.getByLabelText('Note')).toHaveValue('Booth 12. Load-in at 8.')
  expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(saveNote).not.toHaveBeenCalled()
})

test('Cancel and the close button ask too; Save then saves and closes', async () => {
  vi.mocked(saveNote).mockResolvedValue({ ok: true, data: undefined })
  await openFairs()
  await userEvent.clear(screen.getByLabelText('Title'))
  await userEvent.type(screen.getByLabelText('Title'), 'Design fairs')
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveNote).toHaveBeenCalledWith({ id: 'n1', title: 'Design fairs', content: 'Booth 12.' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('a new note with words in it asks before it closes; Save adds it, then saves its body', async () => {
  vi.mocked(addNote).mockResolvedValue({ ok: true, data: { id: 'n9' } })
  vi.mocked(saveNote).mockResolvedValue({ ok: true, data: undefined })
  render(<NotesCard notes={notes} />)
  await userEvent.click(screen.getByRole('button', { name: 'New note' }))
  await userEvent.type(screen.getByLabelText('Title'), 'Walnut')
  await userEvent.type(screen.getByLabelText('Note'), 'Order 40bf.')
  await userEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(addNote).toHaveBeenCalledWith({ title: 'Walnut' })
  expect(saveNote).toHaveBeenCalledWith({ id: 'n9', title: 'Walnut', content: 'Order 40bf.' })
  expect(screen.queryByRole('dialog')).toBeNull()
})
