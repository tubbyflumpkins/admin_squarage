'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Icon, iconButtonClass } from './IconButton'
import Popover from './Popover'
import { focusRing } from './pillClasses'

/** One action in a Menu. */
export type MenuItem = { label: string; href?: string; onSelect?: () => void; tone?: 'danger' }

const itemClass =
  'block w-full rounded-xl px-3 py-2 text-left text-[14px] font-medium outline-none transition-colors hover:bg-squarage-black/5 focus-visible:bg-squarage-black/5'

/**
 * A short list of actions behind a button, on labs' Popover. With no `trigger` the button is the kit's round
 * more icon (IconButton's look), the one every row and page menu uses. Click outside or Escape closes it, and so
 * does choosing an item. Arrow keys move between the items; Escape hands focus back to the button.
 */
export default function Menu({
  trigger,
  label,
  align = 'right',
  items,
}: {
  trigger?: ReactNode
  label: string
  align?: 'left' | 'right'
  items: readonly MenuItem[]
}) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setOpen(false), [])

  // Opened, the first item takes focus so the arrow keys work at once
  useEffect(() => {
    if (open) listRef.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }, [open])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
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

  // Focus goes back to the button first, so whatever the item opens (a dialog) returns focus there
  const choose = (item: MenuItem) => {
    buttonRef.current?.focus()
    close()
    item.onSelect?.()
  }

  return (
    <Popover
      open={open}
      onClose={close}
      align={align}
      sheet={false}
      width="lg:w-max lg:min-w-[200px]"
      className="inline-block"
      trigger={
        <button
          ref={buttonRef}
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className={trigger === undefined ? iconButtonClass : `inline-flex items-center rounded-full transition-colors hover:bg-squarage-black/5 ${focusRing}`}
        >
          {trigger ?? <Icon icon="more" />}
        </button>
      }
    >
      <div ref={listRef} role="menu" aria-label={label} className="flex flex-col p-1.5" onKeyDown={onKeyDown}>
        {items.map((item) => {
          const className = `${itemClass} ${item.tone === 'danger' ? 'text-squarage-red' : 'text-squarage-black'}`
          return item.href ? (
            <Link key={item.label} href={item.href} role="menuitem" tabIndex={-1} onClick={() => choose(item)} className={className}>
              {item.label}
            </Link>
          ) : (
            <button key={item.label} type="button" role="menuitem" tabIndex={-1} onClick={() => choose(item)} className={className}>
              {item.label}
            </button>
          )
        })}
      </div>
    </Popover>
  )
}
