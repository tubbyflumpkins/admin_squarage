import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { addProjectLink, deleteProject, removeProjectLink, saveProjectNotes, updateProjectLink } from './actions'
import ProjectActions, { deletionNote } from './ProjectActions'
import ProjectLinks from './ProjectLinks'
import ProjectNotes from './ProjectNotes'

vi.mock('./actions', () => ({
  createProject: vi.fn(),
  renameProject: vi.fn(),
  saveProjectNotes: vi.fn(),
  setProjectDone: vi.fn(),
  deleteProject: vi.fn(),
  addProjectLink: vi.fn(),
  updateProjectLink: vi.fn(),
  removeProjectLink: vi.fn(),
}))
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))

afterEach(() => vi.clearAllMocks())

const links = [
  { id: 'l1', label: 'Venue contract', url: 'https://example.com/contract' },
  { id: 'l2', label: 'Booth layout', url: 'https://example.com/booth' },
]

function renderLinks(rows = links) {
  return render(
    <ToastProvider>
      <ProjectLinks projectId="p1" links={rows} />
    </ToastProvider>,
  )
}

test('each link opens its address in a new tab, with noopener noreferrer', () => {
  renderLinks()
  const link = screen.getByRole('link', { name: 'Venue contract (opens in a new tab)' })
  expect(link).toHaveAttribute('href', 'https://example.com/contract')
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
})

test('a stored address that is not http or https shows its label with no link', () => {
  renderLinks([{ id: 'l9', label: 'Old trick', url: 'javascript:alert(1)' }])
  expect(screen.getByText('Old trick')).toBeInTheDocument()
  expect(screen.queryByRole('link')).toBeNull()
})

test('adding a link sends its label and address, and the dialog closes', async () => {
  vi.mocked(addProjectLink).mockResolvedValue({ ok: true, data: { id: 'l3' } })
  renderLinks([])
  await userEvent.click(screen.getByRole('button', { name: 'Add link' }))
  const dialog = screen.getByRole('dialog', { name: 'New link' })
  await userEvent.type(within(dialog).getByLabelText('Label'), 'Card reader')
  await userEvent.type(within(dialog).getByLabelText('Address'), 'example.com/reader')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(addProjectLink).toHaveBeenCalledWith({ projectId: 'p1', label: 'Card reader', url: 'example.com/reader' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('a refused address shows its message on the field, and the dialog stays open', async () => {
  vi.mocked(addProjectLink).mockResolvedValue({
    ok: false,
    message: 'Check the marked fields.',
    fields: { url: 'Use a web address that starts with http or https.' },
  })
  renderLinks([])
  await userEvent.click(screen.getByRole('button', { name: 'Add link' }))
  const dialog = screen.getByRole('dialog', { name: 'New link' })
  await userEvent.type(within(dialog).getByLabelText('Label'), 'Trick')
  await userEvent.type(within(dialog).getByLabelText('Address'), 'javascript:alert(1)')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(await within(dialog).findByText('Use a web address that starts with http or https.')).toBeInTheDocument()
  expect(within(dialog).getByLabelText('Address')).toHaveAttribute('aria-invalid', 'true')
  expect(screen.getByRole('dialog', { name: 'New link' })).toBeInTheDocument()
})

test('editing a link opens it filled in and saves the change', async () => {
  vi.mocked(updateProjectLink).mockResolvedValue({ ok: true, data: undefined })
  renderLinks()
  await userEvent.click(screen.getByRole('button', { name: 'Link actions: Booth layout' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }))
  const dialog = screen.getByRole('dialog', { name: 'Link' })
  const label = within(dialog).getByLabelText('Label')
  expect(label).toHaveValue('Booth layout')
  expect(within(dialog).getByLabelText('Address')).toHaveValue('https://example.com/booth')
  await userEvent.clear(label)
  await userEvent.type(label, 'Booth plan')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(updateProjectLink).toHaveBeenCalledWith({ id: 'l2', label: 'Booth plan', url: 'https://example.com/booth' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('removing a link takes it off the card at once', async () => {
  vi.mocked(removeProjectLink).mockResolvedValue({ ok: true, data: undefined })
  renderLinks()
  await userEvent.click(screen.getByRole('button', { name: 'Link actions: Venue contract' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
  expect(removeProjectLink).toHaveBeenCalledWith({ id: 'l1' })
  expect(screen.queryByRole('link', { name: 'Venue contract' })).toBeNull()
  expect(screen.getByRole('link', { name: 'Booth layout (opens in a new tab)' })).toBeInTheDocument()
})

test('a remove that fails puts the link back and says so', async () => {
  vi.mocked(removeProjectLink).mockResolvedValue({ ok: false, message: 'You cannot do that.' })
  renderLinks()
  await userEvent.click(screen.getByRole('button', { name: 'Link actions: Venue contract' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
  expect(await screen.findByText('You cannot do that.')).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Venue contract (opens in a new tab)' })).toBeInTheDocument()
})

test('notes save with a busy button, and Save waits for a change', async () => {
  let finish: (value: { ok: true; data: undefined }) => void = () => {}
  vi.mocked(saveProjectNotes).mockReturnValue(new Promise((resolve) => (finish = resolve)))
  render(<ProjectNotes projectId="p1" notes="Load-in is 8am." />)
  const save = screen.getByRole('button', { name: 'Save' })
  expect(save).toBeDisabled()
  await userEvent.type(screen.getByLabelText('Notes'), ' Bring the tent.')
  await userEvent.click(save)
  expect(saveProjectNotes).toHaveBeenCalledWith({ id: 'p1', notes: 'Load-in is 8am. Bring the tent.' })
  expect(save).toHaveAttribute('aria-busy', 'true')
  finish({ ok: true, data: undefined })
  await vi.waitFor(() => expect(save).not.toHaveAttribute('aria-busy', 'true'))
  expect(save).toBeDisabled()
})

test('notes that did not save say why and keep the words', async () => {
  vi.mocked(saveProjectNotes).mockResolvedValue({ ok: false, message: 'That did not save. Try again.' })
  render(<ProjectNotes projectId="p1" notes="" />)
  await userEvent.type(screen.getByLabelText('Notes'), 'Load-in is 8am.')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('That did not save. Try again.')
  expect(screen.getByLabelText('Notes')).toHaveValue('Load-in is 8am.')
})

test.each([
  [4, 2, 'Its 4 tasks and 2 links go with it. Calendar events stay.'],
  [1, 0, 'Its 1 task goes with it. Calendar events stay.'],
  [0, 1, 'Its 1 link goes with it. Calendar events stay.'],
  [1, 1, 'Its 1 task and 1 link go with it. Calendar events stay.'],
  [0, 0, 'Calendar events stay.'],
])('deleting with %i tasks and %i links says %j', (tasks, links, note) => {
  expect(deletionNote(tasks, links)).toBe(note)
})

test('Delete asks first, says what goes, and lands on the projects list', async () => {
  vi.mocked(deleteProject).mockResolvedValue({ ok: true, data: undefined })
  render(
    <ToastProvider>
      <ProjectActions project={{ id: 'p1', name: 'Holiday pop-up', done: false }} taskCount={4} linkCount={2} />
    </ToastProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Project actions' }))
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Rename', 'Mark done', 'Delete'])
  await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
  const dialog = screen.getByRole('dialog', { name: 'Delete this project?' })
  expect(dialog).toHaveTextContent('Its 4 tasks and 2 links go with it. Calendar events stay.')
  expect(deleteProject).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  expect(deleteProject).toHaveBeenCalledWith({ id: 'p1' })
  expect(router.replace).toHaveBeenCalledWith('/projects')
})

test('a done project offers Reopen', async () => {
  render(
    <ToastProvider>
      <ProjectActions project={{ id: 'p1', name: 'Holiday pop-up', done: true }} taskCount={0} linkCount={0} />
    </ToastProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Project actions' }))
  expect(screen.getByRole('menuitem', { name: 'Reopen' })).toBeInTheDocument()
})
