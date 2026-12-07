'use client'

import { focusRing } from './pillClasses'

/** An on/off switch with its label beside it. A button, so Space and Enter flip it. */
export default function Toggle({
  checked,
  onChange,
  label,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`inline-flex items-center gap-3 rounded-full select-none ${focusRing}`}
    >
      <span
        aria-hidden="true"
        className={`relative h-[20px] w-[36px] shrink-0 rounded-full transition-colors duration-200 ${
          checked ? 'bg-squarage-green' : 'bg-gray-300'
        }`}
      >
        <span
          className={`absolute top-[2px] left-[2px] h-[16px] w-[16px] rounded-full bg-white shadow-sm transition-transform duration-200 motion-reduce:transition-none ${
            checked ? 'translate-x-[16px]' : ''
          }`}
        />
      </span>
      <span className="text-[14px] font-medium tracking-[0.01em] text-squarage-black">{label}</span>
    </button>
  )
}
