'use client'

import { useId } from 'react'
import { Field, controlProps, inputClass } from './Field'

/** One choice from a short list, with the browser's own menu. The empty first option hands on null. */
export default function Select<T extends string>({
  label,
  value,
  options,
  onChange,
  placeholder = '',
  name,
  required,
  disabled,
  error,
}: {
  label: string
  value: T | null
  options: readonly { value: T; label: string }[]
  onChange: (value: T | null) => void
  placeholder?: string
  name?: string
  required?: boolean
  disabled?: boolean
  error?: string
}) {
  const id = useId()
  return (
    <Field id={id} label={label} error={error}>
      <div className="relative">
        <select
          {...controlProps(id, error)}
          name={name}
          required={required}
          disabled={disabled}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value === '' ? null : (e.target.value as T))}
          className={`${inputClass} appearance-none pr-9`}
        >
          <option value="">{placeholder}</option>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        <svg
          aria-hidden="true"
          viewBox="0 0 12 8"
          className="pointer-events-none absolute top-1/2 right-3 h-2 w-3 -translate-y-1/2 text-squarage-black/50"
          fill="none"
        >
          <path d="M1 1.5 6 6.5l5-5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </div>
    </Field>
  )
}
