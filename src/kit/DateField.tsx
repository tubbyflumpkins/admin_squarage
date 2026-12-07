'use client'

import { useId } from 'react'
import type { Day } from './days'
import { Field, controlProps, inputClass } from './TextField'

/** A day, picked with the browser's own date input. Clearing it hands on null. */
export default function DateField({
  label,
  value,
  onChange,
  error,
}: {
  label: string
  value: Day | null
  onChange: (value: Day | null) => void
  error?: string
}) {
  const id = useId()
  return (
    <Field id={id} label={label} error={error}>
      <input
        {...controlProps(id, error)}
        type="date"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
        className={inputClass}
      />
    </Field>
  )
}
