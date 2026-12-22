import Link from 'next/link'
import type { ReactNode } from 'react'
import { safeHttpUrl } from '@/lib/url'
import { dangerPill, primaryPill, secondaryPill } from './pillClasses'

// Labs' dangerPill is a size smaller than the others and has no disabled look. pillClasses.ts stays as labs
// has it, so here its size becomes the secondary pill's (Cancel and Delete line up) and the disabled look is added.
const DANGER_SMALL = 'px-3.5 py-1 text-[13px]'
const dangerSized = dangerPill.replace(DANGER_SMALL, 'px-4 py-2 text-sm')
const dangerDisabled = 'disabled:cursor-not-allowed disabled:text-gray-400 disabled:hover:border-gray-300 disabled:hover:text-gray-400'
const looks = { primary: primaryPill, secondary: secondaryPill, danger: `${dangerSized} ${dangerDisabled}` }

// The primary pill has no border and the others do, so each size sets its height outright: one height for all three.
// sm swaps the pills' padding and type for labs' small pill size.
const heights = { md: 'h-[38px]', sm: 'h-8' }
function sized(look: string, size: 'md' | 'sm'): string {
  if (size === 'md') return look
  return look.replace('px-5 py-2 text-sm', 'px-4 py-1 text-[13px]').replace('px-4 py-2 text-sm', 'px-3.5 py-1 text-[13px]')
}

/**
 * A pill-shaped action. With href it is a link (next/link) to another page. `busy` (while it saves) disables it
 * and spins a small ring over its words, which stay in place, unseen but still its name, so the button keeps its width.
 */
export default function Button({
  variant = 'secondary',
  size = 'md',
  type = 'button',
  href,
  download,
  external = false,
  disabled,
  busy = false,
  autoFocus = false,
  onClick,
  children,
}: {
  variant?: 'primary' | 'secondary' | 'danger'
  size?: 'md' | 'sm'
  type?: 'button' | 'submit'
  href?: string
  /** With href: a file the browser saves (a plain link, not a page change); the value is its name. */
  download?: string
  /** With href: an address outside the app (a label to print), opened in a new tab as a plain link. It goes through `safeHttpUrl` here: one that is not http or https is drawn as a disabled button. */
  external?: boolean
  disabled?: boolean
  busy?: boolean
  /** Takes focus when it is drawn: the safe answer of a dialog that asks (Cancel), so Enter does not confirm by itself. A button only, not a link. */
  autoFocus?: boolean
  onClick?: () => void
  children: ReactNode
}) {
  const className = `relative inline-flex items-center justify-center ${heights[size]} ${sized(looks[variant], size)}`
  // A link cannot be disabled, so a disabled or busy one is drawn as a disabled button
  // Disabled or busy, an external link is no live link: it falls through to the disabled button below
  if (href && external && !disabled && !busy) {
    const safe = safeHttpUrl(href)
    if (safe !== null) {
      return (
        <a href={safe} target="_blank" rel="noopener noreferrer" className={className}>
          {children}
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      )
    }
    return (
      <button type="button" disabled className={className}>
        {children}
      </button>
    )
  }
  if (href && download !== undefined && !disabled && !busy) {
    return (
      <a href={href} download={download} className={className}>
        {children}
      </a>
    )
  }
  if (href && !disabled && !busy) {
    return (
      <Link href={href} onClick={onClick} className={className}>
        {children}
      </Link>
    )
  }
  return (
    <button type={type} disabled={disabled || busy} aria-busy={busy || undefined} autoFocus={autoFocus || undefined} onClick={onClick} className={className}>
      {busy ? (
        <>
          <span className="opacity-0">{children}</span>
          <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center">
            <span className="size-4 rounded-full border-2 border-current border-t-transparent motion-safe:animate-spin" />
          </span>
        </>
      ) : (
        children
      )}
    </button>
  )
}
