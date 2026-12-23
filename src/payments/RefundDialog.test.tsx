import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { refundOrder } from './actions'
import { REFUND_ALL_DONE, REFUND_CHANGED, REFUND_GONE, REFUND_UNREACHED } from './refund'
import RefundDialog, { type RefundAsk } from './RefundDialog'

vi.mock('./actions', () => ({ refundOrder: vi.fn() }))

const ASK: RefundAsk = { id: 'o1', number: 21, leftCents: 110, stray: false }
const onClose = vi.fn()
const onSent = vi.fn()
const onStale = vi.fn()
const dialogOf = (asking: RefundAsk | null) => <RefundDialog asking={asking} onClose={onClose} onSent={onSent} onStale={onStale} />
const show = (asking: RefundAsk | null = ASK) => render(dialogOf(asking))
const dialog = (name: string | RegExp = 'Refund $1.10 on order #0021?') => screen.getByRole('dialog', { name })
const amount = () => screen.getByLabelText('Amount')
async function type(text: string) {
  await userEvent.clear(amount())
  if (text !== '') await userEvent.type(amount(), text)
}
/** Selects all that the amount holds and pastes over it, as a person pasting a figure from elsewhere. */
async function pasteOver(text: string) {
  await userEvent.click(amount())
  await userEvent.keyboard('{Control>}a{/Control}')
  await userEvent.paste(text)
}
const sent = (sentCents: number, how: 'sent' | 'already' | 'held' = 'sent') => ({ ok: true as const, data: { sentCents, how } })

beforeEach(() => {
  vi.mocked(refundOrder).mockReset().mockResolvedValue(sent(110))
  onClose.mockReset()
  onSent.mockReset()
  onStale.mockReset()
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

test('Refund sends the amount once, with what this dialog showed as left, tells the page what was sent, and closes', async () => {
  show()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $1.10' }))
  expect(refundOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', amountCents: 110, leftCents: 110 })
  await waitFor(() => expect(onSent).toHaveBeenCalledExactlyOnceWith(110, 'sent'))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onStale).not.toHaveBeenCalled()
})

test('a smaller amount is a part refund: the title and the button follow what is typed', async () => {
  vi.mocked(refundOrder).mockResolvedValue(sent(60))
  show()
  await type('0.60')
  expect(dialog('Refund $0.60 on order #0021?')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $0.60' }))
  expect(refundOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', amountCents: 60, leftCents: 110 })
  await waitFor(() => expect(onSent).toHaveBeenCalledExactlyOnceWith(60, 'sent'))
})

test('a refund Stripe only repeated (it had it already) is told to the page as that', async () => {
  vi.mocked(refundOrder).mockResolvedValue(sent(110, 'already'))
  show()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $1.10' }))
  await waitFor(() => expect(onSent).toHaveBeenCalledExactlyOnceWith(110, 'already'))
})

test('a refund Stripe holds for approval is nobody\'s error: the dialog closes with no red words, and the page is told it is held', async () => {
  vi.mocked(refundOrder).mockResolvedValue(sent(110, 'held'))
  show()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $1.10' }))
  await waitFor(() => expect(onSent).toHaveBeenCalledExactlyOnceWith(110, 'held'))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onStale).not.toHaveBeenCalled()
  expect(screen.queryByRole('alert')).toBeNull()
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

describe('text in the field that is not an amount (the review\'s I2): what is typed and what the button names always agree', () => {
  // On a $20.00 payment, so that every amount the field could wrongly keep would fit in what is left
  const TWENTY: RefundAsk = { ...ASK, leftCents: 2000 }
  const off = async () => {
    expect(dialog('Refund order #0021?')).toBeInTheDocument()
    const button = screen.getByRole('button', { name: 'Refund' })
    expect(button).toBeDisabled()
    await userEvent.click(button)
    expect(refundOrder).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: /^Refund \$/ })).toBeNull()
  }

  test.each(['5,50', '1.105', '-5', '$5.50 USD', 'abc', '5.5.5'])('"%s" pasted over the filled amount: no amount is armed, and the field says why', async (text) => {
    show(TWENTY)
    await pasteOver(text)
    expect(amount()).toHaveValue(text)
    expect(screen.getByText('That is not an amount.')).toBeInTheDocument()
    expect(amount()).toBeInvalid()
    await off()
  })

  test.each(['1.105', '5.555', '1,10', '5,5', '-5'])('"%s" typed key by key: the last readable part of it is not what is sent', async (text) => {
    show(TWENTY)
    await type(text)
    expect(amount()).toHaveValue(text)
    await off()
  })

  test('the field left with such text still sends nothing, whatever it says under it', async () => {
    show(TWENTY)
    await pasteOver('5,50')
    await userEvent.tab()
    expect(amount()).toHaveValue('5,50')
    await off()
  })

  test('typed again as an amount, it is armed again with exactly that', async () => {
    vi.mocked(refundOrder).mockResolvedValue(sent(550))
    show(TWENTY)
    await pasteOver('5,50')
    await type('5.50')
    expect(screen.queryByText('That is not an amount.')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Refund $5.50' }))
    expect(refundOrder).toHaveBeenCalledExactlyOnceWith({ id: 'o1', amountCents: 550, leftCents: 2000 })
  })

  test('the same amount typed again after such text is armed again too (the field hands on no change, the dialog still hears it is readable)', async () => {
    show(TWENTY)
    await pasteOver('20,00')
    await off()
    await type('20.00')
    expect(screen.getByRole('button', { name: 'Refund $20.00' })).toBeEnabled()
  })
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
  expect(onStale).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Refund $1.10' })).toBeEnabled()
})

describe('the order is not what this dialog showed (the review\'s I1 and M3)', () => {
  test.each([REFUND_CHANGED, REFUND_ALL_DONE, REFUND_GONE])('"%s": the dialog closes and hands the words to the page, so they outlive it; nothing is told as sent', async (words) => {
    vi.mocked(refundOrder).mockResolvedValue({ ok: false, message: words })
    show()
    await userEvent.click(screen.getByRole('button', { name: 'Refund $1.10' }))
    await waitFor(() => expect(onStale).toHaveBeenCalledExactlyOnceWith(words))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onSent).not.toHaveBeenCalled()
  })

  test('the page read afresh under the open dialog does not re-arm it with new numbers: it keeps saying, and sending, what it showed when it opened', async () => {
    vi.mocked(refundOrder).mockResolvedValue({ ok: false, message: 'Stripe did not answer. The refund may still have gone through. Look at the order in a minute before trying again.' })
    const TWENTY: RefundAsk = { ...ASK, leftCents: 2000 }
    const { rerender } = show(TWENTY)
    await type('5')
    await userEvent.click(screen.getByRole('button', { name: 'Refund $5.00' }))
    expect(await screen.findByText(/^Stripe did not answer\./)).toBeInTheDocument()
    // its refund was recorded after all, and the page behind came back with $15.00 left
    rerender(dialogOf({ ...TWENTY, leftCents: 1500 }))
    // the words are still there, and so is what it showed
    expect(screen.getByText(/^Stripe did not answer\./)).toBeInTheDocument()
    expect(screen.getByText('Up to $20.00 can be refunded.')).toBeInTheDocument()
    expect(amount()).toHaveValue('$5')
    await userEvent.click(screen.getByRole('button', { name: 'Refund $5.00' }))
    // the second press says $20.00 was shown: the server, which reads $15.00, refuses it (refundAction.test.ts)
    expect(vi.mocked(refundOrder).mock.calls.map(([input]) => input)).toEqual([{ id: 'o1', amountCents: 500, leftCents: 2000 }, { id: 'o1', amountCents: 500, leftCents: 2000 }])
  })
})

test('a call that never came back says the refund may have gone through, never "That did not save."', async () => {
  vi.mocked(refundOrder).mockRejectedValue(new Error('network'))
  show()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $1.10' }))
  expect(await screen.findByText(REFUND_UNREACHED)).toBeInTheDocument()
  expect(screen.queryByText(/did not save/)).toBeNull()
  expect(onSent).not.toHaveBeenCalled()
  expect(onClose).not.toHaveBeenCalled()
})

test('the server\'s word on the amount is the field\'s, said once, and gone when the amount changes', async () => {
  vi.mocked(refundOrder).mockResolvedValue({ ok: false, message: 'Only $0.50 is left to refund.', fields: { amountCents: 'Only $0.50 is left to refund.' } })
  show()
  await userEvent.click(screen.getByRole('button', { name: 'Refund $1.10' }))
  expect(await screen.findAllByText('Only $0.50 is left to refund.')).toHaveLength(1)
  expect(amount()).toBeInvalid()
  await type('0.50')
  expect(screen.queryByText('Only $0.50 is left to refund.')).toBeNull()
})

test('while it is being sent the button is busy and Cancel waits: a second press sends nothing more', async () => {
  let answer: (value: ReturnType<typeof sent>) => void = () => {}
  vi.mocked(refundOrder).mockReturnValue(new Promise((resolve) => (answer = resolve)))
  show()
  const button = screen.getByRole('button', { name: 'Refund $1.10' })
  await userEvent.click(button)
  expect(button).toBeDisabled()
  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled()
  await userEvent.keyboard('{Escape}')
  expect(onClose).not.toHaveBeenCalled()
  answer(sent(110))
  await waitFor(() => expect(onSent).toHaveBeenCalledTimes(1))
  expect(refundOrder).toHaveBeenCalledTimes(1)
})

test('a stray payment (Stripe took money on an order paid another way): the words name Stripe\'s payment, never the order\'s own', () => {
  show({ ...ASK, stray: true })
  const asked = dialog('Refund $1.10 of the Stripe payment on order #0021?')
  expect(within(asked).getByText('It goes back to the way Stripe was paid. The order stays as it is. This cannot be undone.')).toBeInTheDocument()
  expect(within(asked).getByRole('button', { name: 'Refund $1.10' })).toBeEnabled()
})
