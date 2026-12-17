import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ToastProvider } from '@/kit/Toast'
import { addTask, completeTask, deleteTask, reopenTask, updateTask } from './actions'
import type { TaskRow } from './groups'
import TaskDialog from './TaskDialog'
import TaskList from './TaskList'

vi.mock('./actions', () => ({
  addTask: vi.fn(),
  updateTask: vi.fn(),
  completeTask: vi.fn(),
  reopenTask: vi.fn(),
  deleteTask: vi.fn(),
}))

afterEach(() => vi.clearAllMocks())

const people = [
  { id: 'u1', name: 'Dylan Selden' },
  { id: 'u2', name: 'Mateo' },
]
const projects = [{ id: 'p1', name: 'Pop-up' }]

function task(over: Partial<TaskRow> = {}): TaskRow {
  return {
    id: 't1',
    title: 'Send the invoice',
    ownerId: 'u1',
    ownerName: 'Dylan Selden',
    dueDay: '2026-12-09',
    notes: '',
    projectId: null,
    projectName: null,
    orderId: null,
    buildItemId: null,
    repeat: null,
    completedAt: null,
    ...over,
  }
}

test('the dialog saves through a real form submit', async () => {
  vi.mocked(updateTask).mockResolvedValue({ ok: true, data: undefined })
  const onClose = vi.fn()
  render(<TaskDialog task={task()} people={people} projects={projects} onClose={onClose} />)
  const title = screen.getByLabelText('Title')
  await userEvent.clear(title)
  await userEvent.type(title, 'Send the final invoice')
  await userEvent.selectOptions(screen.getByLabelText('Repeat'), 'monthly')
  await userEvent.selectOptions(screen.getByLabelText('Project'), 'p1')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(updateTask).toHaveBeenCalledTimes(1)
  expect(updateTask).toHaveBeenCalledWith({
    id: 't1',
    title: 'Send the final invoice',
    ownerId: 'u1',
    dueDay: '2026-12-09',
    notes: '',
    projectId: 'p1',
    repeat: 'monthly',
  })
  expect(onClose).toHaveBeenCalled()
})

test('a failed save shows a Notice and marks the field, and the dialog stays open', async () => {
  vi.mocked(updateTask).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { dueDay: 'A repeat needs a due day.' } })
  const onClose = vi.fn()
  render(<TaskDialog task={task({ dueDay: null })} people={people} projects={projects} onClose={onClose} />)
  await userEvent.selectOptions(screen.getByLabelText('Repeat'), 'weekly')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect((await screen.findByText('Check the marked fields.')).closest('[role=alert]')).not.toBeNull()
  expect(screen.getByText('A repeat needs a due day.')).toBeInTheDocument()
  expect(onClose).not.toHaveBeenCalled()
})

test('the dialog keeps a project that is not on the list, so a save does not drop it', () => {
  render(<TaskDialog task={task({ projectId: 'old', projectName: 'Last year' })} people={people} projects={projects} onClose={() => {}} />)
  expect(screen.getByLabelText('Project')).toHaveValue('old')
})

test('Delete takes two presses: the first asks, the second deletes', async () => {
  vi.mocked(deleteTask).mockResolvedValue({ ok: true, data: undefined })
  const onClose = vi.fn()
  render(<TaskDialog task={task()} people={people} projects={projects} onClose={onClose} />)
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(deleteTask).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Delete for good?' }))
  expect(deleteTask).toHaveBeenCalledWith({ id: 't1' })
  expect(onClose).toHaveBeenCalled()
})

test.each([
  ['typing', async () => userEvent.type(screen.getByLabelText('Notes'), 'x')],
  ['pressing elsewhere in the dialog', async () => userEvent.click(screen.getByLabelText('Title'))],
  ['Escape', async () => userEvent.keyboard('{Escape}')],
])('%s puts Delete back, and the dialog stays open', async (_, act) => {
  const onClose = vi.fn()
  render(<TaskDialog task={task()} people={people} projects={projects} onClose={onClose} />)
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(screen.getByRole('button', { name: 'Delete for good?' })).toBeInTheDocument()
  await act()
  expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  expect(deleteTask).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

test('Escape with a changed field keeps the dialog open with the text, and says so; Discard closes without saving', async () => {
  const onClose = vi.fn()
  render(<TaskDialog task={task()} people={people} projects={projects} onClose={onClose} />)
  await userEvent.type(screen.getByLabelText('Notes'), 'Net 30.')
  await userEvent.keyboard('{Escape}')
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Notes')).toHaveValue('Net 30.')
  expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(updateTask).not.toHaveBeenCalled()
})

test('Cancel with a change asks too; Save then saves', async () => {
  vi.mocked(updateTask).mockResolvedValue({ ok: true, data: undefined })
  const onClose = vi.fn()
  render(<TaskDialog task={task()} people={people} projects={projects} onClose={onClose} />)
  await userEvent.selectOptions(screen.getByLabelText('Owner'), 'u2')
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(updateTask).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', ownerId: 'u2' }))
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('Escape with nothing changed closes at once', async () => {
  const onClose = vi.fn()
  render(<TaskDialog task={task()} people={people} projects={projects} onClose={onClose} />)
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(screen.queryByText('You have unsaved changes.')).toBeNull()
})

test('Add task opens the dialog empty with the place\'s owner and project, and Save adds everything set there', async () => {
  vi.mocked(addTask).mockResolvedValue({ ok: true, data: { id: 'n1' } })
  renderList([], { addDefaults: { ownerId: 'u1', projectId: 'p1' } })
  expect(screen.queryByLabelText('New task')).toBeNull()
  await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
  const dialog = screen.getByRole('dialog', { name: 'New task' })
  const inside = within(dialog)
  expect(inside.getByLabelText('Title')).toHaveValue('')
  expect(inside.getByLabelText('Owner')).toHaveValue('u1')
  expect(inside.getByLabelText('Project')).toHaveValue('p1')
  expect(inside.queryByRole('button', { name: 'Delete' })).toBeNull()
  await userEvent.type(inside.getByLabelText('Title'), 'Order the plywood')
  await userEvent.type(inside.getByLabelText('Due'), '2026-12-11')
  await userEvent.type(inside.getByLabelText('Notes'), 'Baltic birch')
  await userEvent.click(inside.getByRole('button', { name: 'Save' }))
  expect(addTask).toHaveBeenCalledWith({ title: 'Order the plywood', ownerId: 'u1', dueDay: '2026-12-11', notes: 'Baltic birch', projectId: 'p1', repeat: null })
  expect(updateTask).not.toHaveBeenCalled()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(await screen.findByText('Task added.')).toBeInTheDocument()
})

test('a failed add keeps the dialog open with what was typed and says why', async () => {
  vi.mocked(addTask).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { ownerId: 'Pick someone from the list.' } })
  renderList([], { addDefaults: {} })
  await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
  await userEvent.type(screen.getByLabelText('Title'), 'Order the plywood')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect((await screen.findByText('Check the marked fields.')).closest('[role=alert]')).not.toBeNull()
  expect(screen.getByText('Pick someone from the list.')).toBeInTheDocument()
  expect(screen.getByLabelText('Title')).toHaveValue('Order the plywood')
})

test('the added task is marked in the list once the page brings it, and the mark goes after a moment', async () => {
  vi.mocked(addTask).mockResolvedValue({ ok: true, data: { id: 'n1' } })
  const props = { today: '2026-12-09', people, projects, canOpenOrders: false, empty: { title: 'Nothing to do.' }, addDefaults: { ownerId: 'u1' } }
  const { container, rerender } = render(
    <ToastProvider>
      <TaskList rows={[task()]} {...props} />
    </ToastProvider>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
  await userEvent.type(screen.getByLabelText('Title'), 'Order the plywood')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(container.querySelector('[data-marked]')).toBeNull()
  vi.useFakeTimers()
  try {
    rerender(
      <ToastProvider>
        <TaskList rows={[task(), task({ id: 'n1', title: 'Order the plywood', dueDay: null })]} {...props} />
      </ToastProvider>,
    )
    expect(container.querySelector('[data-marked]')).toHaveTextContent('Order the plywood')
    act(() => vi.advanceTimersByTime(4000))
    expect(container.querySelector('[data-marked]')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})

test('a task added for someone else on Mine says where it went', async () => {
  vi.mocked(addTask).mockResolvedValue({ ok: true, data: { id: 'n1' } })
  renderList([], { addDefaults: { ownerId: 'u1' } })
  await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
  await userEvent.type(screen.getByLabelText('Title'), 'Draw the poster')
  await userEvent.selectOptions(screen.getByLabelText('Owner'), 'u2')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(await screen.findByText('Task added for Mateo.')).toBeInTheDocument()
})

test('a done project passes its name, so the Project field names it though no open list holds it', async () => {
  renderList([], { addDefaults: { projectId: 'p-done', projectName: 'Last year' } })
  await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
  const field = screen.getByLabelText('Project')
  expect(field).toHaveValue('p-done')
  expect(within(field).getByRole('option', { selected: true })).toHaveTextContent('Last year')
})

test('a default project on no list and with no name passed reads "This project", never "Unknown"', async () => {
  renderList([], { addDefaults: { projectId: 'p-order' } })
  await userEvent.click(screen.getByRole('button', { name: 'Add task' }))
  const field = screen.getByLabelText('Project')
  expect(within(field).getByRole('option', { selected: true })).toHaveTextContent('This project')
  expect(within(field).queryByRole('option', { name: 'Unknown' })).toBeNull()
})

test('a list with no addDefaults has no Add task button', () => {
  renderList([task()])
  expect(screen.queryByRole('button', { name: 'Add task' })).toBeNull()
})

function renderList(rows: TaskRow[], over: Partial<Parameters<typeof TaskList>[0]> = {}) {
  return render(
    <ToastProvider>
      <TaskList rows={rows} today="2026-12-09" people={people} projects={projects} canOpenOrders={false} empty={{ title: 'Nothing to do.', hint: 'Add a task above.' }} {...over} />
    </ToastProvider>,
  )
}

test('the list is grouped by time', () => {
  renderList([task(), task({ id: 't2', title: 'Old', dueDay: '2026-12-01' }), task({ id: 't3', title: 'Someday', dueDay: null })])
  expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Overdue', 'Today', 'No date'])
})

const orderTask = () => task({ projectId: 'p-order', projectName: 'Order 23 · Sarah K.', orderId: 'o23' })

test("an order's task shows its label as a link to the order for someone who can open orders", () => {
  renderList([orderTask()], { showProject: true, canOpenOrders: true })
  expect(screen.getByRole('link', { name: 'Order 23 · Sarah K.' })).toHaveAttribute('href', '/orders/o23')
})

test("an order's task shows its label as plain text for someone who cannot open orders", () => {
  renderList([orderTask()], { showProject: true, canOpenOrders: false })
  expect(screen.getByText('Order 23 · Sarah K.')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Order 23 · Sarah K.' })).toBeNull()
})

test("for someone who cannot open orders, an order's task does not open its dialog, and its tick still works", async () => {
  vi.mocked(completeTask).mockResolvedValue({ ok: true, data: undefined })
  renderList([orderTask()], { showProject: true, canOpenOrders: false })
  expect(screen.queryByRole('button', { name: /Send the invoice/ })).toBeNull()
  await userEvent.click(screen.getByText('Send the invoice'))
  expect(screen.queryByRole('dialog')).toBeNull()
  await userEvent.click(screen.getByRole('checkbox', { name: 'Send the invoice' }))
  expect(completeTask).toHaveBeenCalledWith({ id: 't1' })
})

test("for someone who can open orders, an order's task opens its dialog with its notes", async () => {
  renderList([{ ...orderTask(), notes: 'Ship to the back door.' }], { showProject: true, canOpenOrders: true })
  await userEvent.click(screen.getByRole('button', { name: /Send the invoice/ }))
  expect(within(screen.getByRole('dialog', { name: 'Task' })).getByLabelText('Notes')).toHaveValue('Ship to the back door.')
})

const buildTask = () => task({ title: 'Build Chuck', projectId: 'p-order', projectName: 'Order 23 · Sarah K.', orderId: 'o23', buildItemId: 'i1', notes: 'Walnut top.' })

test("a build task's dialog says whose it is, and has no Project, no Repeat and no Delete", () => {
  render(<TaskDialog task={buildTask()} people={people} projects={projects} onClose={vi.fn()} />)
  const dialog = screen.getByRole('dialog', { name: 'Task' })
  expect(within(dialog).getByText('Build task for Order 23 · Sarah K.')).toBeInTheDocument()
  expect(within(dialog).queryByLabelText('Project')).toBeNull()
  expect(within(dialog).queryByLabelText('Repeat')).toBeNull()
  expect(within(dialog).queryByRole('button', { name: 'Delete' })).toBeNull()
  for (const label of ['Title', 'Owner', 'Due', 'Notes']) expect(within(dialog).getByLabelText(label)).toBeInTheDocument()
})

test("a build task saves its title, owner, day and notes, with its project as it is and no repeat", async () => {
  vi.mocked(updateTask).mockResolvedValue({ ok: true, data: undefined })
  render(<TaskDialog task={buildTask()} people={people} projects={projects} onClose={vi.fn()} />)
  await userEvent.selectOptions(screen.getByLabelText('Owner'), 'u2')
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(updateTask).toHaveBeenCalledWith({ id: 't1', title: 'Build Chuck', ownerId: 'u2', dueDay: '2026-12-09', notes: 'Walnut top.', projectId: 'p-order', repeat: null })
})

test("an ordinary task in an order's project keeps its Delete and says nothing of a build", () => {
  render(<TaskDialog task={orderTask()} people={people} projects={projects} onClose={vi.fn()} />)
  expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  expect(screen.queryByText(/Build task for/)).toBeNull()
})

test('an ordinary project is plain text whoever looks', () => {
  renderList([task({ projectId: 'p1', projectName: 'Holiday pop-up' })], { showProject: true, canOpenOrders: true })
  expect(screen.getByText('Holiday pop-up')).toBeInTheDocument()
  expect(screen.queryByRole('link', { name: 'Holiday pop-up' })).toBeNull()
})

test('empty, it says so', () => {
  renderList([])
  expect(screen.getByText('Nothing to do.')).toBeInTheDocument()
  expect(screen.getByText('Add a task above.')).toBeInTheDocument()
})

test('a checked row leaves at once', async () => {
  let finish: (value: { ok: true; data: undefined }) => void = () => {}
  vi.mocked(completeTask).mockReturnValue(new Promise((resolve) => (finish = resolve)))
  renderList([task()])
  await userEvent.click(screen.getByRole('checkbox', { name: 'Send the invoice' }))
  // gone before the action has answered
  expect(screen.queryByText('Send the invoice')).not.toBeInTheDocument()
  expect(completeTask).toHaveBeenCalledWith({ id: 't1' })
  await act(async () => finish({ ok: true, data: undefined }))
  expect(screen.queryByText('Send the invoice')).not.toBeInTheDocument()
})

test('a check that fails brings the row back with a danger toast', async () => {
  vi.mocked(completeTask).mockResolvedValue({ ok: false, message: 'That did not save. Try again.' })
  renderList([task()])
  await userEvent.click(screen.getByRole('checkbox', { name: 'Send the invoice' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('That did not save. Try again.')
  expect(screen.getByText('Send the invoice')).toBeInTheDocument()
})

test('on a done task the circle opens it again', async () => {
  vi.mocked(reopenTask).mockResolvedValue({ ok: true, data: undefined })
  renderList([task({ completedAt: '2026-12-08T18:00:00.000Z' })], { grouped: false })
  const circle = screen.getByRole('checkbox', { name: 'Send the invoice' })
  expect(circle).toHaveAttribute('aria-checked', 'true')
  await userEvent.click(circle)
  expect(reopenTask).toHaveBeenCalledWith({ id: 't1' })
  expect(completeTask).not.toHaveBeenCalled()
})

test('pressing a row opens it in the dialog', async () => {
  renderList([task()], { showOwner: true })
  await userEvent.click(screen.getByRole('button', { name: /Send the invoice/ }))
  const dialog = screen.getByRole('dialog', { name: 'Task' })
  expect(within(dialog).getByLabelText('Title')).toHaveValue('Send the invoice')
})

test('a row checked off here and later reopened elsewhere shows again when it comes back', async () => {
  vi.mocked(completeTask).mockResolvedValue({ ok: true, data: undefined })
  const props = { today: '2026-12-09', people, projects, canOpenOrders: false, empty: { title: 'Nothing to do.' } }
  const { rerender } = render(
    <ToastProvider>
      <TaskList rows={[task()]} {...props} />
    </ToastProvider>,
  )
  await userEvent.click(screen.getByRole('checkbox', { name: 'Send the invoice' }))
  // the refresh after the action: the row is gone from the data
  rerender(
    <ToastProvider>
      <TaskList rows={[]} {...props} />
    </ToastProvider>,
  )
  // reopened in another tab: the next refresh brings it back
  rerender(
    <ToastProvider>
      <TaskList rows={[task()]} {...props} />
    </ToastProvider>,
  )
  expect(screen.getByText('Send the invoice')).toBeInTheDocument()
})

test('the dialog compares against the task as it opened: a fresher row from the page is not an unsaved change', async () => {
  const onClose = vi.fn()
  const { rerender } = render(<TaskDialog task={task()} people={people} projects={projects} onClose={onClose} />)
  // The list refreshed under the open dialog (another tab renamed it): the form still holds what it opened with
  rerender(<TaskDialog task={task({ title: 'Send the invoice today', notes: 'Net 30.' })} people={people} projects={projects} onClose={onClose} />)
  await userEvent.keyboard('{Escape}')
  expect(screen.queryByText('You have unsaved changes.')).toBeNull()
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('changed and then put back with a picker, the unsaved notice goes and Escape closes', async () => {
  const onClose = vi.fn()
  render(<TaskDialog task={task()} people={people} projects={projects} onClose={onClose} />)
  await userEvent.selectOptions(screen.getByLabelText('Owner'), 'u2')
  await userEvent.keyboard('{Escape}')
  expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.selectOptions(screen.getByLabelText('Owner'), 'u1')
  expect(screen.queryByText('You have unsaved changes.')).toBeNull()
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(1)
})
