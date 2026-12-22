import Link from 'next/link'
import type { ReactNode } from 'react'

/**
 * One thing in a grid of things without photos, such as a project on the Projects page: a white rounded card,
 * its title (h3) on top and whatever the page lays out under it. The whole card is one link, named by the
 * title: the title's link is stretched over the card, so a click anywhere on it opens `href`, and Tab stops on
 * it once. Keep `children` plain (words, no links or buttons): they sit under the stretch. The border darkens
 * and the title turns green on hover; the focus ring is drawn round the whole card. No hooks: a server page
 * renders it. The parent lays the cards out in a grid.
 */
export default function LinkCard({ href, title, children }: { href: string; title: string; children?: ReactNode }) {
  return (
    <section className="group relative flex flex-col gap-3 rounded-2xl border border-gray-200 bg-white px-5 py-4 shadow-[0_1px_2px_rgba(51,51,51,0.04)] transition-colors hover:border-gray-300">
      <h3 className="text-[17px] font-medium text-squarage-black">
        <Link
          href={href}
          className="outline-none transition-colors group-hover:text-squarage-green after:absolute after:inset-0 after:rounded-2xl after:content-[''] focus-visible:after:outline focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-squarage-green"
        >
          {title}
        </Link>
      </h3>
      {children != null && children !== false && <div className="flex min-w-0 flex-col gap-3">{children}</div>}
    </section>
  )
}
