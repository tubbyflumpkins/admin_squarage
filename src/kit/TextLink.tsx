import Link from 'next/link'
import type { ReactNode } from 'react'
import { focusRing } from './pillClasses'

const tones = { muted: 'text-squarage-black/60', default: 'text-squarage-black' }

/**
 * A link in words, such as a list's "Done (14)": quiet, green on hover, the kit's focus ring.
 * It takes the size of the text around it. No hooks, so a server page can use it.
 */
export default function TextLink({
  href,
  tone = 'muted',
  children,
}: {
  href: string
  tone?: 'muted' | 'default'
  children: ReactNode
}) {
  return (
    <Link href={href} className={`rounded-md ${tones[tone]} transition-colors hover:text-squarage-green ${focusRing}`}>
      {children}
    </Link>
  )
}
