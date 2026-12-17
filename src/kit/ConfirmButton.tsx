'use client'

import { useEffect, useRef, useState } from 'react'
import Button from './Button'

const BACK_AFTER_MS = 4000

/**
 * A button that asks before it acts, in place: the first press turns `label` into `confirmLabel` ("Delete" into
 * "Delete for good?"), the second calls `onConfirm`. Escape, moving focus away or four seconds puts it back;
 * Escape then goes no further, so a dialog around it stays open. While `busy` it shows `confirmLabel` with the
 * busy ring. The failure of what it confirmed is the caller's to show, beside it.
 */
export default function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  busy = false,
  disabled,
  tone = 'danger',
  stayMs = BACK_AFTER_MS,
}: {
  label: string
  confirmLabel: string
  onConfirm: () => void
  busy?: boolean
  disabled?: boolean
  tone?: 'danger' | 'plain'
  /** How long the question stays before the button puts itself back (4 seconds by default); Escape and moving to another control still put it back at once. */
  stayMs?: number
}) {
  const [armed, setArmed] = useState(false)
  const box = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!armed) return
    const back = setTimeout(() => setArmed(false), stayMs)
    return () => clearTimeout(back)
  }, [armed, stayMs])

  function press() {
    if (armed) {
      setArmed(false)
      onConfirm()
      return
    }
    setArmed(true)
    // Some browsers leave a pressed button unfocused; focus it, so a blur or Escape can put it back
    box.current?.querySelector('button')?.focus()
  }

  return (
    <span
      ref={box}
      className="inline-flex"
      onBlur={() => setArmed(false)}
      onKeyDown={(e) => {
        if (armed && e.key === 'Escape') {
          e.stopPropagation()
          setArmed(false)
        }
      }}
    >
      <Button variant={tone === 'danger' ? 'danger' : 'secondary'} busy={busy} disabled={disabled} onClick={press}>
        {armed || busy ? confirmLabel : label}
      </Button>
    </span>
  )
}
