import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { deleteExpense, saveExpense } from './actions'
import Amount from './Amount'
import ExpenseDialog, { formOf } from './ExpenseDialog'
import ExpenseList from './ExpenseList'
import type { ExpenseRow } from './expense'

vi.mock('./actions', () => ({ saveExpense: vi.fn(), deleteExpense: vi.fn(), addExpenseCategory: vi.fn(), addPaidBy: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))

afterEach(() => vi.clearAllMocks())

const categories = ['Revenue', 'Workshop']
const paidBy = ['Revenue', 'Squarage']
const moneyIn: ExpenseRow = { id: 'e1', day: '2025-10-20', name: 'Shopify Transfer', vendor: 'Shopify', category: 'Revenue', paidBy: 'Revenue', costCents: 124654 }
const moneyOut: ExpenseRow = { id: 'e2', day: '2026-02-25', name: 'CNC Enclosure', vendor: 'Amazon', category: 'Workshop', paidBy: 'Squarage', costCents: -11200 }

function openDialog(open: ExpenseRow | 'new') {
  const onClose = vi.fn()
  render(<ExpenseDialog open={open} categories={categories} paidBy={paidBy} today="2026-12-08" onClose={onClose} />)
  return { dialog: screen.getByRole('dialog'), onClose }
}

test('a row opens on its stored direction, its amount without a sign', () => {
  expect(formOf(moneyIn, '2026-12-08')).toMatchObject({ cents: 124654, direction: 'in' })
  expect(formOf(moneyOut, '2026-12-08')).toMatchObject({ cents: 11200, direction: 'out' })
  expect(formOf(null, '2026-12-08')).toMatchObject({ day: '2026-12-08', cents: null, direction: 'out' })
})

test('a money-in row saved without touching the switch stays money in', async () => {
  vi.mocked(saveExpense).mockResolvedValue({ ok: true, data: undefined })
  const { dialog, onClose } = openDialog(moneyIn)
  expect(within(dialog).getByRole('button', { name: 'Money in' })).toHaveAttribute('aria-pressed', 'true')
  expect(within(dialog).getByLabelText('Amount')).toHaveValue('$1,246.54')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(saveExpense).toHaveBeenCalledWith({ id: 'e1', day: '2025-10-20', name: 'Shopify Transfer', vendor: 'Shopify', category: 'Revenue', paidBy: 'Revenue', costCents: 124654, direction: 'in' })
  expect(onClose).toHaveBeenCalled()
})

test('changing only the amount keeps the direction', async () => {
  vi.mocked(saveExpense).mockResolvedValue({ ok: true, data: undefined })
  const { dialog } = openDialog(moneyIn)
  const amount = within(dialog).getByLabelText('Amount')
  await userEvent.clear(amount)
  await userEvent.type(amount, '1,300.10')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(saveExpense).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1', costCents: 130010, direction: 'in' }))
})

test('the switch turns money out into money in', async () => {
  vi.mocked(saveExpense).mockResolvedValue({ ok: true, data: undefined })
  const { dialog } = openDialog(moneyOut)
  expect(within(dialog).getByRole('button', { name: 'Money out' })).toHaveAttribute('aria-pressed', 'true')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Money in' }))
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(saveExpense).toHaveBeenCalledWith(expect.objectContaining({ id: 'e2', costCents: 11200, direction: 'in' }))
})

test('a refusal shows the message and each field its error, and the dialog stays', async () => {
  vi.mocked(saveExpense).mockResolvedValue({ ok: false, message: 'Check the marked fields.', fields: { costCents: 'Enter an amount above zero.' } })
  const { dialog, onClose } = openDialog(moneyOut)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
  expect(within(dialog).getByText('Check the marked fields.')).toBeInTheDocument()
  expect(within(dialog).getByText('Enter an amount above zero.')).toBeInTheDocument()
  expect(onClose).not.toHaveBeenCalled()
})

test('a changed expense asks before it closes', async () => {
  const { dialog, onClose } = openDialog(moneyOut)
  await userEvent.type(within(dialog).getByLabelText('Name'), ' kit')
  await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
  expect(onClose).not.toHaveBeenCalled()
  expect(within(dialog).getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Discard' }))
  expect(onClose).toHaveBeenCalled()
})

test("the dialog's Delete takes two presses", async () => {
  vi.mocked(deleteExpense).mockResolvedValue({ ok: true, data: undefined })
  const { dialog } = openDialog(moneyOut)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  expect(deleteExpense).not.toHaveBeenCalled()
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete for good?' }))
  expect(deleteExpense).toHaveBeenCalledWith({ id: 'e2' })
})

test('money in reads as money in, with a +, never by colour alone; money out has no sign', () => {
  render(
    <>
      <Amount costCents={124654} />
      <Amount costCents={-11200} />
    </>,
  )
  expect(screen.getByText('Money in:').closest('span')?.parentElement).toHaveTextContent('Money in: +$1,246.54')
  expect(screen.getByText('$112.00')).toHaveTextContent(/^\$112\.00$/)
})

test("the row menu's Delete asks first", async () => {
  vi.mocked(deleteExpense).mockResolvedValue({ ok: true, data: undefined })
  render(<ExpenseList rows={[moneyOut]} categories={categories} paidBy={paidBy} today="2026-12-08" />)
  await userEvent.click(screen.getByRole('button', { name: 'Actions for CNC Enclosure' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
  expect(deleteExpense).not.toHaveBeenCalled()
  const dialog = screen.getByRole('dialog', { name: 'Delete this expense?' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  expect(deleteExpense).toHaveBeenCalledWith({ id: 'e2' })
})

test('a row is named by its expense and opens it', async () => {
  render(<ExpenseList rows={[moneyOut]} categories={categories} paidBy={paidBy} today="2026-12-08" />)
  await userEvent.click(screen.getByRole('button', { name: 'CNC Enclosure, Feb 25' }))
  expect(screen.getByRole('dialog', { name: 'CNC Enclosure' })).toBeInTheDocument()
})

test('while the delete is on its way, Escape and Cancel keep the dialog, so a failure shows in it', async () => {
  let answer!: (result: { ok: false; message: string }) => void
  vi.mocked(deleteExpense).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  render(<ExpenseList rows={[moneyOut]} categories={categories} paidBy={paidBy} today="2026-12-08" />)
  await userEvent.click(screen.getByRole('button', { name: 'Actions for CNC Enclosure' }))
  await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
  const dialog = screen.getByRole('dialog', { name: 'Delete this expense?' })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
  await userEvent.keyboard('{Escape}')
  expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled()
  expect(screen.getByRole('dialog', { name: 'Delete this expense?' })).toBeInTheDocument()
  await act(async () => answer({ ok: false, message: 'You cannot do that.' }))
  expect(within(screen.getByRole('dialog', { name: 'Delete this expense?' })).getByRole('alert')).toHaveTextContent('You cannot do that.')
})
