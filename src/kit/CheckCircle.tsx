'use client'

import { disabledLook } from './Field'
import { focusRing } from './pillClasses'

/** A round tick box for a to-do: 20px, green with a white tick when done. `label` is its name to a screen reader. */
export default function CheckCircle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  label: string
  disabled?: boolean
}) {
  // Disabled, green turns the gray a disabled primary Button has
  const look = checked
    ? disabled
      ? 'border-gray-300 bg-gray-300'
      : 'border-squarage-green bg-squarage-green'
    : 'border-gray-300 bg-white hover:border-squarage-green'
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors duration-200 ${disabledLook} ${look} ${focusRing}`}
    >
      {checked && (
        <svg aria-hidden="true" width="10" height="8" viewBox="0 0 8 6" fill="none">
          <path d="M1 3L3 5L7 1" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </button>
  )
}
