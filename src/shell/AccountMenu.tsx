'use client'

import { signOut } from 'next-auth/react'
import Menu from '@/kit/Menu'
import PersonChip from '@/kit/PersonChip'
import type { SessionUser } from '@/auth/roles'
import { canSee } from '@/auth/sections'

/** The signed-in person, top right: Settings, the kit for an admin, Change password for everyone, and Sign out. */
export default function AccountMenu({ user }: { user: SessionUser }) {
  const items = [
    ...(canSee(user.role, 'settings') ? [{ label: 'Settings', href: '/settings' }] : []),
    ...(canSee(user.role, 'kit') ? [{ label: 'Kit', href: '/kit' }] : []),
    ...(canSee(user.role, 'account') ? [{ label: 'Change password', href: '/account' }] : []),
    { label: 'Sign out', onSelect: () => void signOut({ callbackUrl: '/login' }) },
  ]
  return (
    <Menu
      label="Account"
      items={items}
      trigger={
        <span className="px-1.5 py-1">
          <PersonChip name={user.name || user.email} />
        </span>
      }
    />
  )
}
