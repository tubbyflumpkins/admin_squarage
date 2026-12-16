import type { ReactNode } from 'react'

/** The kit's one disabled look, the secondary Button's: gray text, a not-allowed cursor, no hover. */
export const disabledLook = 'disabled:cursor-not-allowed disabled:text-gray-400 disabled:hover:border-gray-300'

/** Labs' input look (TextField): a 38px rounded box, thin gray line, green when focused, red with an error, gray when disabled. */
export const look =
  `w-full rounded-xl border border-gray-300 bg-white px-3 text-[15px] font-medium text-squarage-black outline-none transition-colors placeholder:font-normal placeholder:text-squarage-black/35 hover:border-gray-400 focus:border-squarage-green focus:ring-2 focus:ring-squarage-green/20 aria-[invalid=true]:border-squarage-red aria-[invalid=true]:focus:ring-squarage-red/20 ${disabledLook}`

/** The one-line control's class string, for every field in the kit. */
export const inputClass = `h-[38px] ${look}`

/** The attributes that tie a control to its label and its error. */
export function controlProps(id: string, error?: string) {
  return {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': error ? `${id}-error` : undefined,
  } as const
}

/** A field's frame: its label above the control, its error below (announced when it appears). */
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
        <p id={`${id}-error`} role="alert" className="text-[13px] text-squarage-red">
          {error}
        </p>
      )}
    </div>
  )
}
