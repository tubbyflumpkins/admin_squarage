'use client'

import { useId, useState } from 'react'
import { Field, controlProps, inputClass } from './Field'
import { formatMoney, parseMoney } from './money'

/**
 * An amount of money. Shows "$1,850" when not being edited. Every keystroke
 * whose text is an amount hands on its cents at once (emptying the box hands
 * on null), so a form submitted with Enter never reads stale cents. What is
 * not an amount is never handed on; it is kept on screen with an error once
 * the field is left or Enter is pressed. A new amount from the parent clears
 * that error.
 */
export default function MoneyField({
  label,
  cents,
  onChange,
  error,
}: {
  label: string
  cents: number | null
  onChange: (cents: number | null) => void
  error?: string
}) {
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const [refused, setRefused] = useState(false)

  // The parent set a new amount: whatever refused entry was showing gives way to it
  const [seenCents, setSeenCents] = useState(cents)
  if (cents !== seenCents) {
    setSeenCents(cents)
    setRefused(false)
  }

  const shown = cents === null ? '' : formatMoney(cents)

  /** Hand on what the text says, if it is an amount; true when it is (or is empty). */
  const handOn = (value: string) => {
    if (value.trim() === '') {
      if (cents !== null) onChange(null)
      return true
    }
    const next = parseMoney(value)
    if (next === null) return false
    if (next !== cents) onChange(next)
    return true
  }

  const commit = () => setRefused(!handOn(text))

  const message = refused ? 'Enter an amount' : error
  return (
    <Field id={id} label={label} error={message}>
      <input
        {...controlProps(id, message)}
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
