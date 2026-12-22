import Link from 'next/link'
import { useId, type ReactNode } from 'react'
import Photo from './Photo'
import { focusRing } from './pillClasses'

/** Where a card goes: a page in the app (`href`), or something it opens, such as a dialog (`onSelect`). */
type Target = { href: string; onSelect?: never } | { onSelect: () => void; href?: never }

/**
 * One thing in a grid of things with photos, such as a product on the Products page: a white rounded card, its
 * photo on top (portrait, cropped to fill), the title under it and a quiet meta line (the price) under that, with
 * an optional `pill` beside the title and an optional `note` under the meta. The whole card is one link (`href`), or one button (`onSelect`, such as a
 * product's photo opening its dialog), named by the title and described by the meta. The title turns green on
 * hover, nothing moves. No hooks but `useId`. The parent places it, in a grid.
 */
export default function MediaCard({
  href,
  onSelect,
  photo,
  title,
  meta,
  pill,
  note,
}: Target & {
  photo: { src: string | null; alt: string }
  title: string
  meta?: string
  pill?: ReactNode
  /** One more quiet line under the meta, such as what is set for the product (text, or a small Pill). Part of the card's description. */
  note?: ReactNode
}) {
  const id = useId()
  const hasMeta = meta !== undefined && meta !== ''
  const hasNote = note !== undefined && note !== null && note !== false
  const described = [hasMeta ? `${id}-meta` : null, hasNote ? `${id}-note` : null].filter(Boolean).join(' ')
  const named = { 'aria-labelledby': `${id}-title`, 'aria-describedby': described || undefined }
  const look = `group flex flex-col overflow-hidden rounded-2xl border border-gray-200 bg-white text-left shadow-[0_1px_2px_rgba(51,51,51,0.04)] transition-colors hover:border-gray-300 ${focusRing}`
  const inside = (
    <>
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
        {hasNote && (
          <span id={`${id}-note`} className="mt-0.5 text-[12px] text-squarage-black/50">
            {note}
          </span>
        )}
      </span>
    </>
  )
  if (onSelect) {
    return (
      <button type="button" onClick={onSelect} {...named} className={`w-full cursor-pointer ${look}`}>
        {inside}
      </button>
    )
  }
  return (
    <Link href={href} {...named} className={look}>
      {inside}
    </Link>
  )
}
