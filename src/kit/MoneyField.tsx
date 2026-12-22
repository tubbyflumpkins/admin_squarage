'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { Field, controlProps, inputClass } from './Field'
import { formatMoney, parseMoney } from './money'

/**
 * An amount of money. Shows "$1,850" when not being edited. Every keystroke
 * whose text is an amount hands on its cents at once (emptying the box hands
 * on null), so a form submitted with Enter never reads stale cents. What is
 * not an amount is never handed on; it is kept on screen with an error once
 * the field is left or Enter is pressed, and meanwhile the input is marked
 * invalid (setCustomValidity), so the browser will not submit its form with
 * the last amount that did parse. A new amount from the parent clears both.
 *
 * Outside a form nothing stops a button that reads the last cents handed on: there, pass `onReadable`. It is told
 * on every change whether the text is an amount (or empty), and while it said no, nothing may be sent.
 */
export default function MoneyField({
  label,
  cents,
  onChange,
  name,
  required,
  disabled,
  error,
  onReadable,
}: {
  label: string
  cents: number | null
  onChange: (cents: number | null) => void
  name?: string
  required?: boolean
  disabled?: boolean
  error?: string
  onReadable?: (readable: boolean) => void
}) {
  const id = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [refused, setRefused] = useState(false)

  // The parent set a new amount: whatever refused entry was showing gives way to it
  const [seenCents, setSeenCents] = useState(cents)
  if (cents !== seenCents) {
    setSeenCents(cents)
    setRefused(false)
  }
  // ...and the input is no longer marked invalid (runs after the render that showed the new amount)
  useEffect(() => {
    inputRef.current?.setCustomValidity('')
  }, [cents])

  const shown = cents === null ? '' : formatMoney(cents)

  /** Hand on what the text says, if it is an amount; true when it is (or is empty). Unreadable text marks the input invalid. */
  const handOn = (value: string) => {
    const next = value.trim() === '' ? null : parseMoney(value)
    const readable = next !== null || value.trim() === ''
    inputRef.current?.setCustomValidity(readable ? '' : 'Enter an amount')
    onReadable?.(readable)
    if (readable && next !== cents) onChange(next)
    return readable
  }

  const commit = () => setRefused(!handOn(text))

  const message = refused ? 'Enter an amount' : error
  return (
    <Field id={id} label={label} error={message}>
      <input
        {...controlProps(id, message)}
        ref={inputRef}
        name={name}
        required={required}
        disabled={disabled}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={editing || refused ? text : shown}
        onFocus={() => {
          if (!refused) setText(shown)
          setEditing(true)
        }}
        onChange={(e) => {
          setText(e.target.value)
          handOn(e.target.value)
        }}
        onBlur={() => {
          setEditing(false)
          commit()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
        className={inputClass}
      />
    </Field>
  )
}
