import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { addExpenseCategory, removeExpenseLookup, renameExpenseLookup } from './actions'
import ExpenseLookupsDialog from './ExpenseLookups'

const router = vi.hoisted(() => ({ refresh: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
vi.mock('./actions', () => ({ addExpenseCategory: vi.fn(), addPaidBy: vi.fn(), renameExpenseLookup: vi.fn(), removeExpenseLookup: vi.fn() }))

afterEach(() => vi.clearAllMocks())

const lookups = {
  categories: [
    { id: 'c1', name: 'Materials', uses: 12 },
    { id: 'c2', name: 'Snacks', uses: 0 },
    { id: 'c3', name: 'Workshop', uses: 1 },
  ],
  paidBy: [{ id: 'p1', name: 'Squarage', uses: 40 }],
}

function open(kind: 'category' | 'paidBy' = 'category') {
  render(<ExpenseLookupsDialog kind={kind} lookups={lookups} onClose={() => {}} />)
  return screen.getByRole('dialog', { name: kind === 'category' ? 'Categories' : 'Paid by' })
}

async function pick(row: string, action: 'Rename' | 'Remove') {
  await userEvent.click(screen.getByRole('button', { name: `Actions for ${row}` }))
  await userEvent.click(screen.getByRole('menuitem', { name: action }))
}

test('the dialog lists each name with how many expenses use it', () => {
  const dialog = open()
  expect(within(dialog).getByText('12 expenses')).toBeInTheDocument()
  expect(within(dialog).getByText('Unused')).toBeInTheDocument()
  expect(within(dialog).getByText('1 expense')).toBeInTheDocument()
})

test('a new one is added from the line under the list, which clears', async () => {
  vi.mocked(addExpenseCategory).mockResolvedValue({ ok: true, data: undefined })
  const dialog = open()
  const line = within(dialog).getByLabelText('New category')
  await userEvent.type(line, 'Shipping supplies')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }))
  expect(addExpenseCategory).toHaveBeenCalledWith({ name: 'Shipping supplies' })
  expect(line).toHaveValue('')
})

test('Rename sends the new name and says its expenses follow', async () => {
  vi.mocked(renameExpenseLookup).mockResolvedValue({ ok: true, data: { moved: 12 } })
  open()
  await pick('Materials', 'Rename')
  const dialog = screen.getByRole('dialog', { name: 'Rename Materials' })
  expect(within(dialog).getByText('Its 12 expenses take the new name.')).toBeInTheDocument()
  const field = within(dialog).getByLabelText('Name')
  await userEvent.clear(field)
  await userEvent.type(field, 'Lumber')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(renameExpenseLookup).toHaveBeenCalledWith({ kind: 'category', id: 'c1', name: 'Lumber' })
  expect(screen.queryByRole('dialog', { name: 'Rename Materials' })).toBeNull()
})

test('removing an unused one just removes it', async () => {
  vi.mocked(removeExpenseLookup).mockResolvedValue({ ok: true, data: { moved: 0 } })
  open()
  await pick('Snacks', 'Remove')
  const dialog = screen.getByRole('dialog', { name: 'Remove Snacks?' })
  expect(within(dialog).getByText('No expense uses it.')).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
  expect(removeExpenseLookup).toHaveBeenCalledWith({ kind: 'category', id: 'c2' })
})

test('removing a used one asks where its expenses go, offering the others, then moves and removes', async () => {
  vi.mocked(removeExpenseLookup).mockResolvedValue({ ok: true, data: { moved: 12 } })
  open()
  await pick('Materials', 'Remove')
  const dialog = screen.getByRole('dialog', { name: 'Remove Materials?' })
  const select = within(dialog).getByLabelText('Move its 12 expenses to')
  expect(within(select).queryByRole('option', { name: 'Materials' })).toBeNull()
  await userEvent.selectOptions(select, 'c3')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Move and remove' }))
  expect(removeExpenseLookup).toHaveBeenCalledWith({ kind: 'category', id: 'c1', moveToId: 'c3' })
  expect(screen.queryByRole('dialog', { name: 'Remove Materials?' })).toBeNull()
})

test('a used one with nothing else to move to cannot be removed, and says why', async () => {
  open('paidBy')
  await pick('Squarage', 'Remove')
  const dialog = screen.getByRole('dialog', { name: 'Remove Squarage?' })
  expect(within(dialog).getByText(/Add one first/)).toBeInTheDocument()
  expect(within(dialog).getByRole('button', { name: 'Move and remove' })).toBeDisabled()
})

test('a refused removal shows why and stays open', async () => {
  vi.mocked(removeExpenseLookup).mockResolvedValue({ ok: false, message: 'Move its 2 expenses first.' })
  open()
  await pick('Snacks', 'Remove')
  const dialog = screen.getByRole('dialog', { name: 'Remove Snacks?' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
  expect(await within(dialog).findByText('Move its 2 expenses first.')).toBeInTheDocument()
  // the count it showed was stale: the page is read again
  expect(router.refresh).toHaveBeenCalledTimes(1)
})
