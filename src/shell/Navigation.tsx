'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { SessionUser } from '@/auth/roles'
import Logo from '@/kit/Logo'
import { focusRing } from '@/kit/pillClasses'
import AccountMenu from './AccountMenu'
import { isActive, navFor } from './nav'

/** Labs' bar, made soft: labs' rolling logo and "Admin", the role's sections, the account menu on the right. */
export default function Navigation({ user }: { user: SessionUser }) {
  const pathname = usePathname()
  return (
    <header className="h-14 shrink-0 border-b border-gray-200 bg-cream">
      <div className="mx-auto flex h-full max-w-[1400px] items-center gap-8 px-6">
        {/* In a window narrower than the bar, the logo and the sections scroll sideways inside the bar: nothing is cut off, and the page itself gets
            no wider. The account menu stays outside the part that scrolls (its panel would be clipped inside it), so it is always in reach. The
            padding keeps a focus ring whole; the margin gives its room back. */}
        <div className="-m-1.5 flex min-w-0 flex-1 items-center justify-between gap-6 overflow-x-auto p-1.5 [scrollbar-width:thin]">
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
