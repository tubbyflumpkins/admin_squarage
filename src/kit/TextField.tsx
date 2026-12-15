'use client'

import { useId } from 'react'
import { Field, controlProps, inputClass, look } from './Field'

const textareaClass = `min-h-[96px] py-2 ${look}`

/**
 * A line (or with `multiline`, a box of `rows` lines, 4 unless asked) of text. Controlled: every key is handed on
 * at once. `readOnly` shows a value to select and copy that cannot be typed over (an order's payment link).
 */
export default function TextField({
  label,
  value,
  onChange,
  type = 'text',
  name,
  placeholder,
  required,
  disabled,
  readOnly,
  multiline = false,
  rows = 4,
  hideLabel,
  autoFocus,
  autoComplete,
  error,
}: {
  label: string
  value: string
  onChange: (text: string) => void
  type?: 'text' | 'email' | 'password' | 'url'
  name?: string
  placeholder?: string
  required?: boolean
  disabled?: boolean
  /** Shown, focusable and selectable, but not typed over. */
  readOnly?: boolean
  multiline?: boolean
  /** How tall a multiline box is, in lines. */
  rows?: number
  hideLabel?: boolean
  autoFocus?: boolean
  /** The browser's autofill hint, such as 'username' or 'current-password'. */
  autoComplete?: string
  error?: string
}) {
  const id = useId()
  const shared = {
    ...controlProps(id, error),
    name,
    value,
    placeholder,
    required,
    disabled,
    readOnly,
    autoFocus,
    autoComplete,
  }
  return (
    <Field id={id} label={label} hideLabel={hideLabel} error={error}>
      {multiline ? (
        <textarea {...shared} rows={rows} onChange={(e) => onChange(e.target.value)} className={textareaClass} />
      ) : (
        <input {...shared} type={type} onChange={(e) => onChange(e.target.value)} className={inputClass} />
      )}
    </Field>
  )
}
