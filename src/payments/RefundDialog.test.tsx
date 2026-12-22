import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { refundOrder } from './actions'
import RefundDialog, { type RefundAsk } from './RefundDialog'

vi.mock('./actions', () => ({ refundOrder: vi.fn() }))

const ASK: RefundAsk = { id: 'o1', number: 21, leftCents: 110 }
const onClose = vi.fn()
const onSent = vi.fn()
const show = (asking: RefundAsk | null = ASK) => render(<RefundDialog asking={asking} onClose={onClose} onSent={onSent} />)
const dialog = (name: string | RegExp = 'Refund $1.10 on order #0021?') => screen.getByRole('dialog', { name })
const amount = () => screen.getByLabelText('Amount')
async function type(text: string) {
  await userEvent.clear(amount())
  if (text !== '') await userEvent.type(amount(), text)
}

beforeEach(() => {
  vi.mocked(refundOrder).mockReset().mockResolvedValue({ ok: true, data: { sentCents: 110 } })
  onClose.mockReset()
  onSent.mockReset()
})

test('nothing asked: no dialog', () => {
  show(null)
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('it asks with all that is left filled in: the amount in the title and on the button, what it means, and focus on Cancel', async () => {
  show()
  expect(amount()).toHaveValue('$1.10')
  expect(within(dialog()).getByText('Up to $1.10 can be refunded.')).toBeInTheDocument()
  expect(within(dialog()).getByText('It goes back to the way the customer paid. This cannot be undone.')).toBeInTheDocument()
  expect(within(dialog()).getByRole('button', { name: 'Refund $1.10' })).toBeEnabled()
  await waitFor(() => expect(within(dialog()).getByRole('button', { name: 'Cancel' })).toHaveFocus())
  expect(refundOrder).not.toHaveBeenCalled()
})

test('Refund sends the amount once, tells the page what was sent, and closes', async () => {
  show()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $1.10' }))
  expect(refundOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', amountCents: 110 })
  await waitFor(() => expect(onSent).toHaveBeenCalledExactlyOnceWith(110))
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('a smaller amount is a part refund: the title and the button follow what is typed', async () => {
  vi.mocked(refundOrder).mockResolvedValue({ ok: true, data: { sentCents: 60 } })
  show()
  await type('0.60')
  expect(dialog('Refund $0.60 on order #0021?')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $0.60' }))
  expect(refundOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', amountCents: 60 })
  await waitFor(() => expect(onSent).toHaveBeenCalledExactlyOnceWith(60))
})

test('more than is left is refused in the field, and the button cannot be pressed', async () => {
  show()
  await type('1.11')
  expect(screen.getByText('Only $1.10 is left to refund.')).toBeInTheDocument()
  expect(amount()).toBeInvalid()
  expect(dialog('Refund order #0021?')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Refund' })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: 'Refund' }))
  expect(refundOrder).not.toHaveBeenCalled()
})

test.each(['0', '0.00', ''])('"%s" is no amount: the button cannot be pressed', async (text) => {
  show()
  await type(text)
  expect(screen.getByRole('button', { name: 'Refund' })).toBeDisabled()
  if (text !== '') expect(screen.getByText('Type an amount to refund.')).toBeInTheDocument()
  expect(refundOrder).not.toHaveBeenCalled()
})

test('Enter in the amount refunds nothing: only the button does', async () => {
  show()
  await type('0.60')
  await userEvent.keyboard('{Enter}')
  expect(refundOrder).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

test('Cancel and Escape refund nothing', async () => {
  show()
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(onClose).toHaveBeenCalledTimes(1)
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(2)
  expect(refundOrder).not.toHaveBeenCalled()
  expect(onSent).not.toHaveBeenCalled()
})

test('a refusal of Stripe\'s is said in the dialog, which stays open; nothing is told as sent', async () => {
  vi.mocked(refundOrder).mockResolvedValue({ ok: false, message: 'This payment is disputed. Stripe will not refund it while the dispute is open.' })
  show()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $1.10' }))
  expect(await screen.findByText('This payment is disputed. Stripe will not refund it while the dispute is open.')).toBeInTheDocument()
  expect(onSent).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Refund $1.10' })).toBeEnabled()
})

test('the server found less left than the page showed: its words are the field\'s, said once, and gone when the amount changes', async () => {
  vi.mocked(refundOrder).mockResolvedValue({ ok: false, message: 'Only $0.50 is left to refund.', fields: { amountCents: 'Only $0.50 is left to refund.' } })
  show()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $1.10' }))
  expect(await screen.findAllByText('Only $0.50 is left to refund.')).toHaveLength(1)
  expect(amount()).toBeInvalid()
  await type('0.50')
  expect(screen.queryByText('Only $0.50 is left to refund.')).toBeNull()
})

test('while it is being sent the button is busy and Cancel waits: a second press sends nothing more', async () => {
  let answer: (value: { ok: true; data: { sentCents: number } }) => void = () => {}
  vi.mocked(refundOrder).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  show()
  const button = screen.getByRole('button', { name: 'Refund $1.10' })
  await userEvent.click(button)
  expect(button).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await userEvent.keyboard('{Escape}')
  expect(onClose).not.toHaveBeenCalled()
  answer({ ok: true, data: { sentCents: 110 } })
  await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1))
  expect(refundOrder).toHaveBeenCalledTimes(1)
})
