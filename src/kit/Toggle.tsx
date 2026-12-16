'use client'

import { disabledLook } from './Field'
import { focusRing } from './pillClasses'

/** An on/off switch with its label beside it. A button, so Space and Enter flip it. Disabled, it is gray and cannot be flipped. */
export default function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
}) {
  // Disabled, green turns the gray a disabled primary Button has; off is a shade lighter, so on and off still differ
  const track = disabled ? (checked ? 'bg-gray-300' : 'bg-gray-200') : checked ? 'bg-squarage-green' : 'bg-gray-300'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`inline-flex items-center gap-3 rounded-full select-none ${disabledLook} ${focusRing}`}
    >
      <span aria-hidden="true" className={`relative h-[20px] w-[36px] shrink-0 rounded-full transition-colors duration-200 ${track}`}>
        <span
          className={`absolute top-[2px] left-[2px] h-[16px] w-[16px] rounded-full bg-white shadow-sm transition-transform duration-200 motion-reduce:transition-none ${
            checked ? 'translate-x-[16px]' : ''
          }`}
        />
      </span>
      <span className={`text-[14px] font-medium tracking-[0.01em] ${disabled ? 'text-gray-400' : 'text-squarage-black'}`}>{label}</span>
    </button>
  )
}
