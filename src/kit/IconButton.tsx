import Link from 'next/link'
import { focusRing } from './pillClasses'

/** Each icon's strokes, on a 24 by 24 grid. */
const paths = {
  left: <path d="M15 6l-6 6 6 6" />,
  right: <path d="M9 6l6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  more: (
    <>
      <circle cx="5" cy="12" r="1" />
      <circle cx="12" cy="12" r="1" />
      <circle cx="19" cy="12" r="1" />
    </>
  ),
}

/** The round, quiet look, shared with `Menu`'s own more trigger. Kit only. */
export const iconButtonClass = `inline-flex size-[38px] shrink-0 items-center justify-center rounded-full text-squarage-black/60 transition-colors hover:bg-squarage-black/5 hover:text-squarage-black disabled:cursor-not-allowed disabled:text-gray-300 disabled:hover:bg-transparent ${focusRing}`

/** One of the kit's small drawn icons, hidden from a screen reader (its button carries the name). Kit only. */
export function Icon({ icon }: { icon: keyof typeof paths }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {paths[icon]}
    </svg>
  )
}

/** A round, quiet 38px button (the height of Button and the fields) with a small drawn icon, such as the week's arrows. `label` is what a screen reader says. With href it is a link. */
export default function IconButton({
  label,
  icon,
  onClick,
  href,
  disabled,
}: {
  label: string
  icon: 'left' | 'right' | 'plus' | 'close' | 'more'
  onClick?: () => void
  href?: string
  disabled?: boolean
}) {
  const drawn = <Icon icon={icon} />
  // A link cannot be disabled, so a disabled one is drawn as a disabled button, as Button does
  if (href && !disabled) {
    return (
      <Link href={href} onClick={onClick} aria-label={label} className={iconButtonClass}>
        {drawn}
      </Link>
    )
  }
  return (
    <button type="button" aria-label={label} disabled={disabled} onClick={onClick} className={iconButtonClass}>
      {drawn}
    </button>
  )
}
