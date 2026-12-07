'use client'

import { useId, useState } from 'react'
import { formatMoney, parseMoney } from './money'
import { Field, controlProps, inputClass } from './TextField'

/**
 * An amount of money. Shows "$1,850" when not being edited; what is typed is
 * read as cents on blur or Enter. What is not an amount is kept on screen with
 * an error and never handed on. Emptying the box hands on null.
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

  const shown = cents === null ? '' : formatMoney(cents)

  const commit = () => {
    if (text.trim() === '') {
      setRefused(false)
      if (cents !== null) onChange(null)
      return
    }
    const next = parseMoney(text)
    if (next === null) {
      setRefused(true)
      return
    }
    setRefused(false)
    if (next !== cents) onChange(next)
  }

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
        onChange={(e) => setText(e.target.value)}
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
