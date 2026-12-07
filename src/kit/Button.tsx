import Link from 'next/link'
import type { ReactNode } from 'react'
import { dangerPill, primaryPill, secondaryPill } from './pillClasses'

// Labs' dangerPill has no disabled look (and pillClasses.ts stays as labs has it), so it is added here
const dangerDisabled = 'disabled:cursor-not-allowed disabled:text-gray-400 disabled:hover:border-gray-300 disabled:hover:text-gray-400'
const looks = { primary: primaryPill, secondary: secondaryPill, danger: `${dangerPill} ${dangerDisabled}` }

/** A pill-shaped action. With href it is a link (next/link) to another page. */
export default function Button({
  variant = 'secondary',
  type = 'button',
  href,
  disabled,
  onClick,
  children,
}: {
  variant?: 'primary' | 'secondary' | 'danger'
  type?: 'button' | 'submit'
  href?: string
  disabled?: boolean
  onClick?: () => void
  children: ReactNode
}) {
  const className = `inline-flex items-center justify-center ${looks[variant]}`
  // A link cannot be disabled, so a disabled one is drawn as a disabled button
  if (href && !disabled) {
    return (
      <Link href={href} onClick={onClick} className={className}>
        {children}
      </Link>
    )
  }
  return (
    <button type={type} disabled={disabled} onClick={onClick} className={className}>
      {children}
    </button>
  )
}
