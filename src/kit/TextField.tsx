'use client'

import { useId } from 'react'
import { Field, controlProps, inputClass, look } from './Field'

const textareaClass = `min-h-[96px] py-2 ${look}`

/** A line (or with `multiline`, a box) of text. Controlled: every key is handed on at once. */
export default function TextField({
  label,
  value,
  onChange,
  type = 'text',
  name,
  placeholder,
  required,
  multiline = false,
  hideLabel,
  autoFocus,
  error,
}: {
  label: string
  value: string
  onChange: (text: string) => void
  type?: 'text' | 'email' | 'password'
  name?: string
  placeholder?: string
  required?: boolean
  multiline?: boolean
  hideLabel?: boolean
  autoFocus?: boolean
  error?: string
}) {
  const id = useId()
  const shared = {
    ...controlProps(id, error),
    name,
    value,
    placeholder,
    required,
    autoFocus,
  }
  return (
    <Field id={id} label={label} hideLabel={hideLabel} error={error}>
      {multiline ? (
        <textarea {...shared} rows={4} onChange={(e) => onChange(e.target.value)} className={textareaClass} />
      ) : (
        <input {...shared} type={type} onChange={(e) => onChange(e.target.value)} className={inputClass} />
      )}
    </Field>
  )
}
