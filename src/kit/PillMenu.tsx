'use client'

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import Pill, { pillShape, pillTones, type PillTone } from './Pill'
import Popover from './Popover'
import { focusRing } from './pillClasses'

/** One choice of a PillMenu. `current` is the one the pill holds now: it is marked, and picking it only closes the menu. */
export type PillChoice = { key: string; label: string; tone?: PillTone; current?: boolean; onSelect?: () => void }

// A pressed pill's tint is a little deeper than a plain one's
const pressTones: Record<PillTone, string> = {
  neutral: 'hover:bg-gray-200 aria-expanded:bg-gray-200',
  green: 'hover:bg-squarage-green/20 aria-expanded:bg-squarage-green/20',
  orange: 'hover:bg-squarage-orange/20 aria-expanded:bg-squarage-orange/20',
  red: 'hover:bg-squarage-red/20 aria-expanded:bg-squarage-red/20',
  blue: 'hover:bg-squarage-blue/20 aria-expanded:bg-squarage-blue/20',
}
const dotTones: Record<PillTone, string> = {
  neutral: 'bg-gray-300',
  green: 'bg-squarage-green',
  orange: 'bg-squarage-orange',
  red: 'bg-squarage-red',
  blue: 'bg-squarage-blue',
}

const choiceClass =
  'flex w-full items-center gap-2.5 whitespace-nowrap rounded-xl px-3 py-2 text-left text-[14px] font-medium text-squarage-black outline-none transition-colors hover:bg-squarage-black/5 focus-visible:bg-squarage-black/5'
// The pill is 22px tall in a 44px row: its press area reaches 10px above and below it
const reach = "relative before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-['']"

// The Popover's own gap between the pill and its panel (mt-2, mb-2)
const GAP = 8

/**
 * Whether the menu opens above its pill: only when it does not fit below it in the window and does fit above
 * (the last rows of a list). With room neither way it stays below, where the page can scroll to it.
 */
export function opensUp(pill: { top: number; bottom: number }, menuHeight: number, windowHeight: number): boolean {
  const fitsBelow = pill.bottom + GAP + menuHeight <= windowHeight
  const fitsAbove = pill.top - GAP - menuHeight >= 0
  return !fitsBelow && fitsAbove
}

/**
 * A status tag that is pressed to change it: the kit's Pill in its tone with a small caret, opening a soft menu
 * of choices with the one it holds marked. For a row's status and its money on the Orders list, where a native
 * select would not look like the tag beside it. `label` says what it is of ("Status of order #0102"): a screen
 * reader hears it before the pill's own words, and the menu is named by it. `note` is one quiet line under the
 * choices, such as why nothing else can be picked. With no choices and no note it is the plain Pill.
 *
 * A button with aria-haspopup="menu". Enter, Space, a click or an arrow key opens it with focus on the choice it
 * holds; arrows, Home and End move; Enter or Space picks; Escape closes it (and nothing around it) with focus
 * back on the pill; Tab or a press outside closes it. In a `List` row it goes in `trailing` or in a column marked
 * `control`, never in a plain column: there it would sit under the row's link.
 *
 * The menu opens below its pill, or above it when there is no room below in the window and there is above
 * (opensUp), measured as it opens. Its panel has no role of its own: the menu names itself.
 */
export default function PillMenu({
  label,
  tone = 'neutral',
  children,
  choices,
  note,
  align = 'right',
}: {
  label: string
  tone?: PillTone
  children: ReactNode
  choices: readonly PillChoice[]
  note?: string | null
  align?: 'left' | 'right'
}) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const insideRef = useRef<HTMLDivElement>(null)
  // Where the open menu is: null until it has been measured (and while it is shut)
  const [side, setSide] = useState<'up' | 'down' | null>(null)
  const noteId = useId()
  const close = useCallback(() => setOpen(false), [])

  // Measured once it is drawn and before it is painted: the pill's place in the window and the menu's own height
  // (its laid-out height, which the opening animation's scale does not change) say which way it opens
  useLayoutEffect(() => {
    const pill = buttonRef.current
    const inside = insideRef.current
    if (!open || !pill || !inside) return setSide(null)
    setSide(opensUp(pill.getBoundingClientRect(), inside.offsetHeight, window.innerHeight) ? 'up' : 'down')
  }, [open])

  // Opened and placed, the choice it holds takes focus (the first, if it holds none of them), so the arrow keys
  // work at once. Only once it is placed: focus on a menu still drawn below the window would scroll the page
  useEffect(() => {
    if (!open || side === null) return
    const list = listRef.current
    ;(list?.querySelector<HTMLElement>('[aria-checked="true"]') ?? list?.querySelector<HTMLElement>('[role="menuitemradio"]'))?.focus()
  }, [open, side])

  if (choices.length === 0 && !note) return <Pill tone={tone}>{children}</Pill>

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"]') ?? [])
    const at = all.indexOf(document.activeElement as HTMLElement)
    const go = (i: number) => {
      e.preventDefault()
      all[(i + all.length) % all.length]?.focus()
    }
    if (e.key === 'ArrowDown') go(at + 1)
    else if (e.key === 'ArrowUp') go(at - 1)
    else if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(all.length - 1)
    else if (e.key === 'Escape') {
      // The menu's Escape is the menu's alone: a Dialog around it must not close too
      e.stopPropagation()
      close()
      buttonRef.current?.focus()
    } else if (e.key === 'Tab') close()
  }

  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (open || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
    e.preventDefault()
    setOpen(true)
  }

  // Focus goes back to the pill first, so whatever the choice opens (a dialog) returns focus there
  const choose = (choice: PillChoice) => {
    buttonRef.current?.focus()
    close()
    if (!choice.current) choice.onSelect?.()
  }

  return (
    <Popover
      open={open}
      onClose={close}
      align={align}
      side={side ?? 'down'}
      sheet={false}
      panelRole={null}
      width="lg:w-max lg:min-w-[200px]"
      className="inline-flex"
      trigger={
        <button
          ref={buttonRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          onKeyDown={onButtonKey}
          className={`${pillShape} ${pillTones[tone]} ${pressTones[tone]} ${reach} cursor-pointer gap-1 transition-colors ${focusRing}`}
        >
          {/* The space is its own text node: in the name it parts the two, and a flex container draws no box for it */}
          <span className="sr-only">{label}:</span>{' '}
          {children}
          <svg aria-hidden="true" viewBox="0 0 12 12" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="-mr-0.5 opacity-70">
            <path d="M3 4.5l3 3 3-3" />
          </svg>
        </button>
      }
    >
      <div ref={insideRef}>
        {choices.length > 0 && (
          <div ref={listRef} role="menu" aria-label={label} aria-describedby={note ? noteId : undefined} className="flex flex-col p-1.5" onKeyDown={onMenuKey}>
            {choices.map((choice) => (
              <button key={choice.key} type="button" role="menuitemradio" aria-checked={choice.current === true} tabIndex={-1} onClick={() => choose(choice)} className={choiceClass}>
                <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dotTones[choice.tone ?? 'neutral']}`} />
                <span className="flex-1">{choice.label}</span>
                {choice.current ? (
                  <svg data-pill-check="" aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="shrink-0 text-squarage-black/50">
                    <path d="M5 12.5l4.5 4.5L19 7.5" />
                  </svg>
                ) : (
                  <span aria-hidden="true" className="size-4 shrink-0" />
                )}
              </button>
            ))}
          </div>
        )}
        {note && (
          <p id={noteId} className={`max-w-[260px] px-4 py-2.5 text-[13px] text-squarage-black/60 ${choices.length > 0 ? 'border-t border-gray-100' : ''}`}>
            {note}
          </p>
        )}
      </div>
    </Popover>
  )
}
