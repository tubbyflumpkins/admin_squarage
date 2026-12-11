'use client'

import { useId } from 'react'
import { Field, controlProps, inputClass, look } from './Field'

/**
 * One choice from a short list, with the browser's own menu. The empty first option hands on null. In a list
 * row (a line's state on the Schedule): `hideLabel` keeps the label for a screen reader only, `compact` is a sm
 * Button tall (32px) so it sits inside a row, and `hideEmpty` leaves the empty option out for a choice that is
 * never none (it stays while the value is null, so the control never shows a choice it does not hold).
 */
export default function Select<T extends string>({
  label,
  value,
  options,
  onChange,
  placeholder = '',
  name,
  required,
  disabled,
  hideLabel,
  hideEmpty = false,
  compact = false,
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
  hideLabel?: boolean
  hideEmpty?: boolean
  compact?: boolean
  error?: string
}) {
  const id = useId()
  return (
    <Field id={id} label={label} hideLabel={hideLabel} error={error}>
      <div className="relative">
        <select
          {...controlProps(id, error)}
          name={name}
          required={required}
          disabled={disabled}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value === '' ? null : (e.target.value as T))}
          className={`${compact ? `h-8 ${look}` : inputClass} appearance-none pr-9`}
        >
          {(!hideEmpty || value === null) && <option value="">{placeholder}</option>}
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
