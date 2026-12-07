'use client'

import Image from 'next/image'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import type { SessionUser } from '@/auth/credentials'
import { focusRing } from '@/kit/pillClasses'
import AccountMenu from './AccountMenu'
import { isActive, navFor } from './nav'

/** Labs' bar, made soft: the logo and "Admin", the role's sections, the account menu on the right. */
export default function Navigation({ user }: { user: SessionUser }) {
  const pathname = usePathname()
  return (
    <header className="h-14 shrink-0 border-b border-gray-200 bg-cream">
      <div className="mx-auto flex h-full max-w-[1400px] items-center justify-between px-6">
        <Link href="/" className={`flex items-end gap-2 rounded-md ${focusRing}`}>
          <Image src="/images/logo_main.png" alt="Squarage" width={4761} height={1193} priority className="h-[28px] w-auto" />
          <span className="mb-[-0.18em] text-[39px] leading-none font-black text-squarage-green">
            Admin
          </span>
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
