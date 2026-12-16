'use client'

import { useId } from 'react'
import { Field, inputClass } from './Field'

/**
 * A measure typed as text, such as a side in inches or a weight in pounds, with its unit inside the box at the
 * right. It hands on exactly what is typed: reading it as a number, and saying what is wrong, is the caller's,
 * so a half-typed "12." is never lost. `invalid` marks the box red; the words that say why are the caller's too,
 * under the row of boxes, and `describedBy` names them for a screen reader.
 */
export default function MeasureField({
  label,
  value,
  onChange,
  unit,
  unitName,
  invalid = false,
  describedBy,
  name,
  disabled,
}: {
  label: string
  value: string
  onChange: (text: string) => void
  /** Shown inside the box, after the value: `in`, `lb`. */
  unit: string
  /** The unit in words, for a screen reader: the field is named "Length, inches". */
  unitName: string
  invalid?: boolean
  describedBy?: string
  name?: string
  disabled?: boolean
}) {
  const id = useId()
  return (
    <Field id={id} label={label}>
      <div className="relative">
        <input
          id={id}
          name={name}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          disabled={disabled}
          value={value}
          aria-label={`${label}, ${unitName}`}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={invalid ? describedBy : undefined}
          onChange={(e) => onChange(e.target.value)}
          className={`${inputClass} pr-9 tabular-nums`}
        />
        <span aria-hidden="true" className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-[13px] text-squarage-black/45">
          {unit}
        </span>
      </div>
    </Field>
  )
}
