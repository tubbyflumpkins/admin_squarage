import { focusRing } from './pillClasses'

/** One step: its name, and a quiet note under it (the day it was reached). */
export type Step<K extends string = string> = { key: K; label: string; note?: string }

/**
 * Where something stands along a few steps in a row: a dot for each, joined by a thin line, its name under it and
 * a quiet note under that. The step at `current` and every one before it are green; `current` is said to a
 * screen reader (aria-current), the earlier ones carry a tick and are described to it as "Done" (a description,
 * so a step's name and text stay the step alone). With `onPick` each step is a button that hands on its key, the
 * current one too (the owner may press it again to no effect); without, it only shows. `disabled` holds the
 * buttons while a pick is being saved: they are said to be disabled (aria-disabled) and ignore a press, but keep
 * the keyboard's place, which a truly disabled button would drop to the page. An ordered list named `label`. No hooks: a server page renders
 * the showing kind. No box of its own: the parent puts it in a Card.
 */
export default function Steps<K extends string>({
  label,
  steps,
  current,
  onPick,
  disabled = false,
}: {
  label: string
  steps: readonly Step<K>[]
  /** The step it stands at, or null when it stands at none. */
  current: K | null
  onPick?: (key: K) => void
  disabled?: boolean
}) {
  const at = steps.findIndex((step) => step.key === current)
  return (
    <ol aria-label={label} className="flex">
      {steps.map((step, i) => {
        const reached = i <= at
        const here = i === at
        const dot = (
          <span
            aria-hidden="true"
            className={`flex h-5 w-5 items-center justify-center rounded-full border transition-colors duration-200 ${
              reached ? 'border-squarage-green bg-squarage-green' : 'border-gray-300 bg-white group-hover:border-squarage-green'
            } ${here ? 'ring-4 ring-squarage-green/15' : ''}`}
          >
            {reached && !here && (
              <svg width="10" height="8" viewBox="0 0 8 6" fill="none">
                <path d="M1 3L3 5L7 1" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </span>
        )
        const name = <span className={`text-[13px] leading-5 ${here ? 'font-bold text-squarage-black' : reached ? 'font-medium text-squarage-black' : 'font-medium text-squarage-black/60'}`}>{step.label}</span>
        return (
          <li key={step.key} aria-current={!onPick && here ? 'step' : undefined} aria-description={!onPick && reached && !here ? 'Done' : undefined} className="relative flex min-w-0 flex-1 flex-col items-center text-center">
            {i > 0 && <span aria-hidden="true" className={`absolute top-[9px] right-1/2 left-0 h-0.5 ${reached ? 'bg-squarage-green' : 'bg-gray-200'}`} />}
            {i < steps.length - 1 && <span aria-hidden="true" className={`absolute top-[9px] right-0 left-1/2 h-0.5 ${i < at ? 'bg-squarage-green' : 'bg-gray-200'}`} />}
            {onPick ? (
              <button
                type="button"
                aria-current={here ? 'step' : undefined}
                aria-description={reached && !here ? 'Done' : undefined}
                aria-disabled={disabled || undefined}
                onClick={() => !disabled && onPick(step.key)}
                className={`group relative flex flex-col items-center gap-1.5 rounded-md px-2 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 ${focusRing}`}
              >
                {dot}
                {name}
              </button>
            ) : (
              <span className="relative flex flex-col items-center gap-1.5 px-2">
                {dot}
                {name}
              </span>
            )}
            {step.note !== undefined && <span className="px-2 text-[13px] leading-5 text-squarage-black/60 tabular-nums">{step.note}</span>}
          </li>
        )
      })}
    </ol>
  )
}
