'use client'

import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'

/** Asked when the dialog would close: true means the form kept it open (it has unsaved changes and now says so). */
export type CloseGuard = MutableRefObject<(() => boolean) | null>

/**
 * The owner's half, in the component that renders the `Dialog`: the guard to hand the form, and the close to
 * give the `Dialog` (Escape, the backdrop, its close button). It asks the form first; with no form mounted,
 * or nothing changed, it closes.
 */
export function useGuardedClose(onClose: () => void): { guard: CloseGuard; requestClose: () => void } {
  const guard: CloseGuard = useRef(null)
  const requestClose = useCallback(() => {
    if (!guard.current?.()) onClose()
  }, [onClose])
  return { guard, requestClose }
}

/**
 * The form's half: while `changed`, a close (from the dialog, or the form's own Cancel through `requestClose`)
 * does not close. `asking` turns on, and the form shows "You have unsaved changes." with Discard (its
 * `onClose`) and Save in place of its buttons. `onAsk` runs as it asks (to put an armed Delete back);
 * `stopAsking` is for any change to a field; once nothing differs from what the form opened with, the question
 * goes by itself. With nothing changed a close closes at once.
 * The task, event, note and expense dialogs use it.
 */
export function useCloseGuard({
  guard,
  changed,
  onClose,
  onAsk,
}: {
  guard: CloseGuard
  changed: boolean
  onClose: () => void
  onAsk?: () => void
}): { asking: boolean; stopAsking: () => void; requestClose: () => void } {
  const [asking, setAsking] = useState(false)
  // Back to what it opened with (a field typed back, a picker put back): nothing is unsaved, so the question goes
  if (asking && !changed) setAsking(false)
  const ask = useRef(onAsk)
  ask.current = onAsk
  useEffect(() => {
    guard.current = () => {
      if (!changed) return false
      ask.current?.()
      setAsking(true)
      return true
    }
    return () => {
      guard.current = null
    }
  }, [changed, guard])
  const requestClose = () => {
    if (!guard.current?.()) onClose()
  }
  const stopAsking = useCallback(() => setAsking(false), [])
  return { asking, stopAsking, requestClose }
}

/**
 * For a short confirm in a dialog (Remove this link?): while `hold` (its action is in flight) a close from the
 * dialog (Escape, the backdrop, its close button) does nothing, so a failure that arrives shows in the dialog
 * instead of being lost with it. The owner hands it the guard from `useGuardedClose`.
 */
export function useHoldOpen(guard: CloseGuard, hold: boolean): void {
  useEffect(() => {
    guard.current = () => hold
    return () => {
      guard.current = null
    }
  }, [guard, hold])
}
