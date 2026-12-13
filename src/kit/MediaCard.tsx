import Link from 'next/link'
import { useId, type ReactNode } from 'react'
import Photo from './Photo'
import { focusRing } from './pillClasses'

/**
 * One thing in a grid of things with photos, such as a product on the Products page: a white rounded card, its
 * photo on top (portrait, cropped to fill), the title under it and a quiet meta line (the price) under that, with
 * an optional `pill` beside the title. The whole card is one link, named by the title and described by the meta.
 * The title turns green on hover, nothing moves. The parent places it, in a grid.
 */
export default function MediaCard({
  href,
  photo,
  title,
  meta,
  pill,
}: {
  href: string
  photo: { src: string | null; alt: string }
  title: string
  meta?: string
  pill?: ReactNode
}) {
  const id = useId()
  const hasMeta = meta !== undefined && meta !== ''
  return (
    <Link
      href={href}
      aria-labelledby={`${id}-title`}
      aria-describedby={hasMeta ? `${id}-meta` : undefined}
      className={`group flex flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white shadow-[0_1px_2px_rgba(51,51,51,0.04)] transition-colors hover:border-gray-300 ${focusRing}`}
    >
      <Photo src={photo.src} alt={photo.alt} ratio="portrait" rounded={false} />
      <span className="flex flex-col gap-0.5 px-4 pt-3 pb-3.5">
        <span className="flex items-start justify-between gap-2">
          <span id={`${id}-title`} className="text-[15px] font-medium text-squarage-black transition-colors group-hover:text-squarage-green">
            {title}
          </span>
          {pill !== undefined && <span className="shrink-0">{pill}</span>}
        </span>
        {hasMeta && (
          <span id={`${id}-meta`} className="text-[13px] text-squarage-black/60 tabular-nums">
            {meta}
          </span>
        )}
      </span>
    </Link>
  )
}
