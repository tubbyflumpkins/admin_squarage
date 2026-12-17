import type { Role } from '@/auth/roles'
import { canSee, type Section } from '@/auth/sections'

// Pure: the bar's items and which one is current, for server and client alike

export interface NavItem {
  section: Section
  label: string
  href: string
}

export const NAV_ITEMS: readonly NavItem[] = [
  { section: 'home', label: 'Home', href: '/' },
  { section: 'projects', label: 'Projects', href: '/projects' },
  { section: 'calendar', label: 'Calendar', href: '/calendar' },
  { section: 'orders', label: 'Orders', href: '/orders' },
  { section: 'products', label: 'Products', href: '/products' },
  { section: 'expenses', label: 'Expenses', href: '/expenses' },
  { section: 'emails', label: 'Emails', href: '/emails' },
]

/** The items this role may open, in bar order. */
export function navFor(role: Role): NavItem[] {
  return NAV_ITEMS.filter((item) => canSee(role, item.section))
}

/** The item is current on its own page and the pages under it. Home only on '/'. */
export function isActive(href: string, pathname: string): boolean {
  if (href === '/') return pathname === '/'
  return pathname === href || pathname.startsWith(`${href}/`)
}
