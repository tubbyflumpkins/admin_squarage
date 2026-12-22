import Link from 'next/link'
import { focusRing } from './pillClasses'

/**
 * A page's views, as links: the tab is in the address, so a server page reads it from its own path.
 * Drawn like the Segmented pill, the current one green. A tab may carry a `count`, said after its label
 * ("Open 9"). `compact` is the small size, for a second row of tabs under a page's own (a list's views).
 */
export default function Tabs({
  label,
  tabs,
  current,
  compact = false,
}: {
  label: string
  tabs: readonly { label: string; href: string; count?: number }[]
  current: string
  compact?: boolean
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
            className={`rounded-full font-medium transition-colors duration-200 ${compact ? 'px-3 py-1 text-[13px]' : 'px-4 py-1.5 text-sm'} ${focusRing} ${
              here ? 'bg-squarage-green text-white shadow-sm' : 'text-squarage-black/70 hover:text-squarage-black'
            }`}
          >
            {tab.label}
            {tab.count !== undefined && (
              <>
                {' '}
                <span className={`ml-0.5 tabular-nums ${here ? 'text-white/80' : 'text-squarage-black/45'}`}>{tab.count}</span>
              </>
            )}
          </Link>
        )
      })}
    </nav>
  )
}
