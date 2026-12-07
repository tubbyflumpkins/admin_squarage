'use client'

import { useId, type ReactNode } from 'react'

/** Labs' input look (TextField): a 38px rounded box, thin gray line, green when focused, red with an error. */
const look =
  'w-full rounded-xl border border-gray-300 bg-white px-3 text-[15px] font-medium text-squarage-black outline-none transition-colors placeholder:font-normal placeholder:text-squarage-black/35 hover:border-gray-400 focus:border-squarage-green focus:ring-2 focus:ring-squarage-green/20 aria-[invalid=true]:border-squarage-red aria-[invalid=true]:focus:ring-squarage-red/20'

/** The one-line control's class string, for every field in the kit. */
export const inputClass = `h-[38px] ${look}`
const textareaClass = `min-h-[96px] py-2 ${look}`

/** The attributes that tie a control to its label and its error. */
export function controlProps(id: string, error?: string) {
  return {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${id}-error` : undefined,
  } as const
}

/** A field's frame: its label above the control, its error below. */
export function Field({
  id,
  label,
  hideLabel = false,
  error,
  children,
}: {
  id: string
  label: string
  hideLabel?: boolean
  error?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className={hideLabel ? 'sr-only' : 'text-[13px] font-medium text-squarage-black/70'}>
        {label}
      </label>
      {children}
      {error && (
        <p id={`${id}-error`} className="text-[13px] text-squarage-red">
          {error}
        </p>
      )}
    </div>
  )
}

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
