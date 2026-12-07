'use client'

import { useEffect, useId, useRef } from 'react'
import { Field, controlProps, inputClass } from './Field'

/**
 * A whole number, such as a count of days. Emptying it hands on null. What is not a whole number in range
 * ("2.5", "40" past max, or text the browser cannot read) is never handed on: the box keeps it and is marked
 * invalid (setCustomValidity), so a real form will not submit while the parent holds the last good value.
 * A whole number in range, an empty box, or a new value from the parent clears the mark.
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
  const inputRef = useRef<HTMLInputElement>(null)
  // The parent set a value: whatever unreadable text was marked gives way to it
  useEffect(() => {
    inputRef.current?.setCustomValidity('')
  }, [value])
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
            ref={inputRef}
            onChange={(e) => {
              const input = e.target
              const text = input.value.trim()
              // An empty value with badInput is text the browser could not read as a number, not an empty box
              const n = text === '' ? null : Number(text)
              const readable = !input.validity.badInput && (n === null || (Number.isInteger(n) && (min === undefined || n >= min) && (max === undefined || n <= max)))
              input.setCustomValidity(readable ? '' : wholeNumberMessage(min, max))
              if (readable && n !== value) onChange(n)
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

/** What the browser says when a form is sent with the box unreadable. */
function wholeNumberMessage(min?: number, max?: number): string {
  if (min !== undefined && max !== undefined) return `Enter a whole number from ${min} to ${max}`
  if (min !== undefined) return `Enter a whole number, ${min} or more`
  if (max !== undefined) return `Enter a whole number, ${max} or less`
  return 'Enter a whole number'
}
