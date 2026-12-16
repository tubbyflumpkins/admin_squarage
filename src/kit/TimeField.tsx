'use client'

import { useId } from 'react'
import { Field, controlProps, inputClass } from './Field'

/** A time of day, 'HH:MM' (24-hour), picked with the browser's own time input. Clearing it hands on null. */
export default function TimeField({
  label,
  value,
  onChange,
  name,
  required,
  disabled,
  error,
}: {
  label: string
  value: string | null
  onChange: (value: string | null) => void
  name?: string
  required?: boolean
  disabled?: boolean
  error?: string
}) {
  const id = useId()
  return (
    <Field id={id} label={label} error={error}>
      <input
        {...controlProps(id, error)}
        type="time"
        name={name}
        required={required}
        disabled={disabled}
        value={value ?? ''}
        // The browser hands on 'HH:MM', or 'HH:MM:SS' if a step asked for seconds: keep the minutes
        onChange={(e) => onChange(e.target.value ? e.target.value.slice(0, 5) : null)}
        className={inputClass}
      />
    </Field>
  )
}
