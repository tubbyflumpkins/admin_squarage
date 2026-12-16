import { act, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ConfirmButton from './ConfirmButton'
import Dialog from './Dialog'

afterEach(() => vi.useRealTimers())

test('the first press asks, the second calls onConfirm once', async () => {
  const onConfirm = vi.fn()
  render(<ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={onConfirm} />)
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(onConfirm).not.toHaveBeenCalled()
  await userEvent.click(screen.getByRole('button', { name: 'Delete for good?' }))
  expect(onConfirm).toHaveBeenCalledTimes(1)
  expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
})

test('Escape puts it back and goes no further: the dialog around it stays open', async () => {
  const onConfirm = vi.fn()
  const onClose = vi.fn()
  render(
    <Dialog open onClose={onClose} title="Task">
      <ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={onConfirm} />
    </Dialog>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
  await userEvent.keyboard('{Escape}')
  expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  expect(onClose).not.toHaveBeenCalled()
  // Not armed, Escape is the dialog's again
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onConfirm).not.toHaveBeenCalled()
})

test('moving focus away puts it back', async () => {
  const onConfirm = vi.fn()
  render(
    <>
      <ConfirmButton label="Remove" confirmLabel="Remove for good?" onConfirm={onConfirm} tone="plain" />
      <input aria-label="Elsewhere" />
    </>,
  )
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(screen.getByRole('button', { name: 'Remove for good?' })).toHaveFocus()
  await userEvent.click(screen.getByLabelText('Elsewhere'))
  expect(screen.getByRole('button', { name: 'Remove' })).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
  expect(onConfirm).not.toHaveBeenCalled()
})

test('four seconds puts it back', () => {
  vi.useFakeTimers()
  const onConfirm = vi.fn()
  render(<ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={onConfirm} />)
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  act(() => {
    vi.advanceTimersByTime(3900)
  })
  expect(screen.getByRole('button', { name: 'Delete for good?' })).toBeInTheDocument()
  act(() => {
    vi.advanceTimersByTime(200)
  })
  expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  expect(onConfirm).not.toHaveBeenCalled()
})

test('busy shows the confirm label, not pressable; disabled is not pressable', async () => {
  const onConfirm = vi.fn()
  const { rerender } = render(<ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={onConfirm} busy />)
  expect(screen.getByRole('button', { name: 'Delete for good?' })).toBeDisabled()
  rerender(<ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={onConfirm} disabled />)
  expect(screen.getByRole('button', { name: 'Delete' })).toBeDisabled()
})
