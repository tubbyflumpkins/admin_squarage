import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { saveEvent } from './actions'
import EventDialog from './EventDialog'
import type { EventRow } from './occurrences'

vi.mock('./actions', () => ({ saveEvent: vi.fn(), deleteEvent: vi.fn() }))

afterEach(() => vi.clearAllMocks())

const event: EventRow = {
  id: 'e1',
  title: 'Pop-up load-in',
  startDay: '2026-12-09',
  endDay: '2026-12-09',
  startTime: '09:00',
  endTime: '11:00',
  location: '',
  notes: '',
  repeat: null,
  repeatUntil: null,
  projectId: null,
  projectName: null,
  orderId: null,
}

function open(onClose = vi.fn(), row: EventRow | null = event) {
  render(<EventDialog open event={row} day="2026-12-09" today="2026-12-08" tasks={[]} projects={[]} onClose={onClose} />)
  return onClose
}

test('Escape with a changed field keeps the dialog open with the text, and says so; Discard closes without saving', async () => {
  const onClose = open()
  await userEvent.type(screen.getByLabelText('Location'), 'Back door')
  await userEvent.keyboard('{Escape}')
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByLabelText('Location')).toHaveValue('Back door')
  expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Discard' }))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(saveEvent).not.toHaveBeenCalled()
})

test('a new event with a title asks before it closes; Save saves it', async () => {
  vi.mocked(saveEvent).mockResolvedValue({ ok: true, data: { id: 'e9' } })
  const onClose = open(vi.fn(), null)
  await userEvent.type(screen.getByLabelText('Title'), 'Fair')
  await userEvent.click(screen.getByRole('button', { name: 'Close' }))
  expect(onClose).not.toHaveBeenCalled()
  expect(screen.getByText('You have unsaved changes.')).toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: 'Save' }))
  expect(saveEvent).toHaveBeenCalledWith(expect.objectContaining({ title: 'Fair', startDay: '2026-12-09', allDay: true }))
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('Escape with nothing changed closes at once', async () => {
  const onClose = open()
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('All day turned on and off again is no change', async () => {
  const onClose = open()
  await userEvent.click(screen.getByRole('switch', { name: 'All day' }))
  await userEvent.click(screen.getByRole('switch', { name: 'All day' }))
  await userEvent.keyboard('{Escape}')
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('Delete still takes two presses', async () => {
  open()
  await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(screen.getByRole('button', { name: 'Delete for good?' })).toBeInTheDocument()
})
