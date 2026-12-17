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
    <header className="h-14 shrink-0 overflow-x-clip border-b border-gray-200 bg-cream">
      <div className="mx-auto flex h-full max-w-[1400px] items-center justify-between px-6">
        <Link href="/" className={`flex rounded-md ${focusRing}`}>
          <Logo instanceId="nav" />
        </Link>
        <div className="flex items-center gap-8">
          <nav aria-label="Sections" className="flex items-center gap-8">
            {navFor(user.role).map((item) => {
              const here = isActive(item.href, pathname)
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={here ? 'page' : undefined}
                  className={`rounded-md text-sm font-medium transition-colors ${focusRing} ${
                    here ? 'text-squarage-green' : 'text-squarage-black hover:text-squarage-orange'
                  }`}
                >
                  {item.label}
                </Link>
              )
            })}
          </nav>
          <AccountMenu user={user} />
        </div>
      </div>
    </header>
  )
}
