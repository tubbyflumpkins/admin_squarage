'use client'

import { useId } from 'react'
import { Field, controlProps, inputClass } from './Field'

/**
 * A whole number, such as a count of days. Emptying it hands on null. A fraction is never handed on: the
 * input keeps it and the browser marks it invalid (step 1), so a real form will not submit it.
 */
export default function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  suffix,
  name,
  required,
  disabled,
  error,
}: {
  label: string
  value: number | null
  onChange: (value: number | null) => void
  min?: number
  max?: number
  /** A word after the box, such as "days". */
  suffix?: string
  name?: string
  required?: boolean
  disabled?: boolean
  error?: string
}) {
  const id = useId()
  const control = controlProps(id, error)
  const suffixId = `${id}-suffix`
  const describedBy = [suffix ? suffixId : null, control['aria-describedby']].filter(Boolean).join(' ') || undefined
  return (
    <Field id={id} label={label} error={error}>
      <div className="flex items-center gap-2">
        <div className={suffix ? 'w-24 shrink-0' : 'w-full'}>
          <input
            {...control}
            aria-describedby={describedBy}
            type="number"
            inputMode="numeric"
            step={1}
            min={min}
            max={max}
            name={name}
            required={required}
            disabled={disabled}
            value={value ?? ''}
            onChange={(e) => {
              const text = e.target.value.trim()
              if (text === '') return onChange(null)
              const n = Number(text)
              if (Number.isInteger(n)) onChange(n)
            }}
            className={`${inputClass} tabular-nums`}
          />
        </div>
        {suffix && (
          <span id={suffixId} className={`text-[15px] ${disabled ? 'text-gray-400' : 'text-squarage-black/60'}`}>
            {suffix}
          </span>
        )}
      </div>
    </Field>
  )
}
