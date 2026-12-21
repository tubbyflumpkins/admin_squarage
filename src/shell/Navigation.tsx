'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { SessionUser } from '@/auth/roles'
import Logo from '@/kit/Logo'
import { focusRing } from '@/kit/pillClasses'
import AccountMenu from './AccountMenu'
import { isActive, navFor } from './nav'

/** Below BAR_FITS_FROM (nav.ts, 1120) the logo and the sections scroll sideways; the width is written out here so Tailwind sees the class. */
const SCROLLS_WHEN_NARROW = 'max-[1120px]:overflow-x-auto max-[1120px]:overflow-y-hidden'

/** Labs' bar, made soft: labs' rolling logo and "Admin", the role's sections, the account menu on the right. */
export default function Navigation({ user }: { user: SessionUser }) {
  const pathname = usePathname()
  return (
    <header className="h-14 shrink-0 border-b border-gray-200 bg-cream">
      <div className="mx-auto flex h-full max-w-[1400px] items-center gap-8 px-6">
        {/* In a window narrower than the bar (below BAR_FITS_FROM, where it stops fitting), the logo and the sections scroll sideways inside the bar:
            nothing is cut off, and the page itself gets no wider. Sideways only (`overflow-y-hidden`): the word "Admin" hangs a little below its box and
            must not make the bar scroll up and down. From that width up nothing scrolls and nothing is clipped, so the logo's tiles roll in from the
            window's edge whole. The account menu stays outside the part that scrolls (its panel would be clipped inside it), so it is always in
            reach. The part that scrolls is the bar's full height and reaches the window's left edge, with a little room on the right, so a focus
            ring and the roll-in stay whole when narrow too. */}
        <div className={`-mr-1.5 -ml-6 flex h-full min-w-0 flex-1 items-center justify-between gap-6 pr-1.5 pl-6 [scrollbar-width:thin] ${SCROLLS_WHEN_NARROW}`}>
          <Link href="/" className={`flex shrink-0 rounded-md ${focusRing}`}>
            <Logo instanceId="nav" />
          </Link>
          <nav aria-label="Sections" className="flex shrink-0 items-center gap-8">
            {navFor(user.role).map((item) => {
              const here = isActive(item.href, pathname)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={here ? 'page' : undefined}
                  className={`shrink-0 whitespace-nowrap rounded-md text-sm font-medium transition-colors ${focusRing} ${
                    here ? 'text-squarage-green' : 'text-squarage-black hover:text-squarage-orange'
                  }`}
                >
                  {item.label}
                </Link>
              )
            })}
          </nav>
        </div>
        <div className="shrink-0">
          <AccountMenu user={user} />
        </div>
      </div>
    </header>
  )
}
