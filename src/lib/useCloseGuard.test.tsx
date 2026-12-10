import { act, renderHook } from '@testing-library/react'
import { useCloseGuard, useGuardedClose, useHoldOpen } from './useCloseGuard'

/** The owner (who renders the Dialog) and the form, as one dialog wires them. */
function wire(changed: boolean, onAsk = vi.fn()) {
  const onClose = vi.fn()
  const owner = renderHook(() => useGuardedClose(onClose))
  const form = renderHook(({ changed }) => useCloseGuard({ guard: owner.result.current.guard, changed, onClose, onAsk }), { initialProps: { changed } })
  return { onClose, onAsk, owner, form }
}

test('with nothing changed, a close closes at once and asks nothing', () => {
  const { onClose, owner, form } = wire(false)
  act(() => owner.result.current.requestClose())
  expect(onClose).toHaveBeenCalledTimes(1)
  act(() => form.result.current.requestClose())
  expect(onClose).toHaveBeenCalledTimes(2)
  expect(form.result.current.asking).toBe(false)
})

test('with a change, a close from the dialog or the form asks instead of closing', () => {
  const { onClose, onAsk, owner, form } = wire(true)
  act(() => owner.result.current.requestClose())
  expect(onClose).not.toHaveBeenCalled()
  expect(form.result.current.asking).toBe(true)
  expect(onAsk).toHaveBeenCalledTimes(1)
  act(() => form.result.current.stopAsking())
  expect(form.result.current.asking).toBe(false)
  act(() => form.result.current.requestClose())
  expect(onClose).not.toHaveBeenCalled()
  expect(form.result.current.asking).toBe(true)
})

test('once the change is undone, a close closes again', () => {
  const { onClose, owner, form } = wire(true)
  form.rerender({ changed: false })
  act(() => owner.result.current.requestClose())
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('with no form mounted, the dialog closes', () => {
  const onClose = vi.fn()
  const owner = renderHook(() => useGuardedClose(onClose))
  act(() => owner.result.current.requestClose())
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('the form unmounted, its guard goes with it', () => {
  const { onClose, owner, form } = wire(true)
  form.unmount()
  act(() => owner.result.current.requestClose())
  expect(onClose).toHaveBeenCalledTimes(1)
})

test('once the form matches what it opened with again, the question goes, by whatever means it got there', () => {
  const { owner, form } = wire(true)
  act(() => owner.result.current.requestClose())
  expect(form.result.current.asking).toBe(true)
  // A picker, say, that never fires the form's change event: only `changed` says so
  form.rerender({ changed: false })
  expect(form.result.current.asking).toBe(false)
  // Changed again, it does not ask until a close asks it to
  form.rerender({ changed: true })
  expect(form.result.current.asking).toBe(false)
})

test('useHoldOpen: while held, a close from the dialog does nothing; let go, it closes', () => {
  const onClose = vi.fn()
  const owner = renderHook(() => useGuardedClose(onClose))
  const held = renderHook(({ hold }) => useHoldOpen(owner.result.current.guard, hold), { initialProps: { hold: true } })
  act(() => owner.result.current.requestClose())
  expect(onClose).not.toHaveBeenCalled()
  held.rerender({ hold: false })
  act(() => owner.result.current.requestClose())
  expect(onClose).toHaveBeenCalledTimes(1)
  held.rerender({ hold: true })
  held.unmount()
  act(() => owner.result.current.requestClose())
  expect(onClose).toHaveBeenCalledTimes(2)
})
