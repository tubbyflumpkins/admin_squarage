import Link from 'next/link'
import type { ReactNode } from 'react'
import { focusRing } from './pillClasses'

/**
 * A white, rounded card. With href its title links to the tool's full page. The parent places it. The title
 * row is at least a sm Button's height (32px), so cards side by side line up whether or not one has an action.
 */
export default function Card({
  title,
  href,
  action,
  children,
}: {
  title?: string
  href?: string
  action?: ReactNode
  children: ReactNode
}) {
  // An empty title is no title
  const hasTitle = Boolean(title)
  const hasHeader = hasTitle || action !== undefined
  return (
    <section className="rounded-2xl border border-gray-200 bg-white px-5 py-4 shadow-[0_1px_2px_rgba(51,51,51,0.04)]">
      {hasHeader && (
        <div className="mb-3 flex min-h-8 items-center justify-between gap-4">
          {hasTitle && (
            <h3 className="text-[17px] font-medium text-squarage-black">
              {href ? (
                <Link href={href} className={`rounded-md hover:text-squarage-green ${focusRing}`}>
                  {title}
                </Link>
              ) : (
                title
              )}
            </h3>
          )}
          {action !== undefined && <div className="ml-auto flex items-center gap-2">{action}</div>}
        </div>
      )}
      {children}
    </section>
  )
}
