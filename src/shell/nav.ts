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

/**
 * The width from which the whole top bar fits with every section (the admin's): below it the logo and the sections scroll sideways inside the bar
 * (Navigation.tsx, `max-[1120px]:`, the same number written out for Tailwind). Measured: the admin's seven sections need 1079 px, so 1120 leaves room.
 * A section added to the bar means measuring again: the e2e in shell.spec.ts fails when the bar no longer fits at this width.
 */
export const BAR_FITS_FROM = 1120
