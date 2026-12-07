import Link from 'next/link'
import { focusRing } from './pillClasses'

/**
 * A page's views, as links: the tab is in the address, so a server page reads it from its own path.
 * Drawn like the Segmented pill, the current one green.
 */
export default function Tabs({
  label,
  tabs,
  current,
}: {
  label: string
  tabs: readonly { label: string; href: string }[]
  current: string
}) {
  return (
    <nav aria-label={label} className="flex w-max gap-1 rounded-full bg-squarage-black/[0.06] p-1">
      {tabs.map((tab) => {
        const here = tab.href === current
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={here ? 'page' : undefined}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors duration-200 ${focusRing} ${
              here ? 'bg-squarage-green text-white shadow-sm' : 'text-squarage-black/70 hover:text-squarage-black'
            }`}
          >
            {tab.label}
          </Link>
        )
      })}
    </nav>
  )
}
