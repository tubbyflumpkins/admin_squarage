import { initials } from './format'

/** Who owns something: a round initials badge and the first name (a screen reader hears the whole name). No one shows "Nobody". */
export default function PersonChip({ name }: { name: string | null }) {
  const trimmed = name?.trim() ?? ''
  if (!trimmed) {
    return (
      <span className="inline-flex items-center gap-2 text-[13px] text-squarage-black/60">
        <span aria-hidden="true" className="h-6 w-6 rounded-full border border-dashed border-gray-300" />
        Nobody
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-2 text-[13px] text-squarage-black" title={trimmed}>
      <span
        aria-hidden="true"
        className="flex h-6 w-6 items-center justify-center rounded-full bg-gray-100 text-[11px] font-medium text-squarage-black/70"
      >
        {initials(trimmed)}
      </span>
      <span aria-hidden="true">{trimmed.split(/\s+/)[0]}</span>
      <span className="sr-only">{trimmed}</span>
    </span>
  )
}
