import Link from 'next/link'
import type { ReactNode } from 'react'
import { dangerPill, primaryPill, secondaryPill } from './pillClasses'

const looks = { primary: primaryPill, secondary: secondaryPill, danger: dangerPill }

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
