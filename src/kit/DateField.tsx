'use client'

import { useId } from 'react'
import type { Day } from './days'
import { Field, controlProps, inputClass } from './Field'

/** A day, picked with the browser's own date input. Clearing it hands on null. */
export default function DateField({
  label,
  value,
  onChange,
  name,
  required,
  disabled,
  error,
}: {
  label: string
  value: Day | null
  onChange: (value: Day | null) => void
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
        type="date"
        name={name}
        required={required}
        disabled={disabled}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
        className={inputClass}
      />
    </Field>
  )
}
