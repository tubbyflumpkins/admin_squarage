import Link from 'next/link'
import type { ReactNode } from 'react'
import { focusRing } from './pillClasses'

const tones = { muted: 'text-squarage-black/60', default: 'text-squarage-black' }

/**
 * A link in words, such as a list's "Done (14)": quiet, green on hover, the kit's focus ring.
 * It takes the size of the text around it. No hooks, so a server page can use it. `external` is an address
 * outside the app (a project's link): it opens in a new tab, with `rel="noopener noreferrer"`.
 */
export default function TextLink({
  href,
  tone = 'muted',
  external = false,
  children,
}: {
  href: string
  tone?: 'muted' | 'default'
  external?: boolean
  children: ReactNode
}) {
  const className = `rounded-md ${tones[tone]} transition-colors hover:text-squarage-green ${focusRing}`
  if (external) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
        {children}
      </a>
    )
  }
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  )
}
