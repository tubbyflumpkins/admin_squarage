import Link from 'next/link'
import type { ReactNode } from 'react'
import { safeHttpUrl } from '@/lib/url'
import { focusRing } from './pillClasses'

const tones = { muted: 'text-squarage-black/60', default: 'text-squarage-black' }

/**
 * A link in words, such as a list's "Done (14)": quiet, green on hover, the kit's focus ring.
 * It takes the size of the text around it. No hooks, so a server page can use it. `external` is an address
 * outside the app (a project's link): it opens in a new tab, with `rel="noopener noreferrer"`, and tells a
 * screen reader so. Its address goes through `safeHttpUrl` here, whoever stored it: one that is not http or
 * https (`javascript:`, `data:`) draws the words alone, with no link.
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
    const safe = safeHttpUrl(href)
    if (safe === null) return <>{children}</>
    return (
      <a href={safe} target="_blank" rel="noopener noreferrer" className={className}>
        {children} <span className="sr-only">(opens in a new tab)</span>
      </a>
    )
  }
  return (
    <Link href={href} className={className}>
      {children}
    </Link>
  )
}
