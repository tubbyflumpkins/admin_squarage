import type { ReactNode } from 'react'

/**
 * A quiet list of facts: each label beside its value, in two columns that line up, such as an order's
 * customer or its money. A description list to assistive tech. A value keeps the line breaks it was typed with
 * (an address). No box of its own: the parent puts it in a Card.
 */
export default function Facts({ rows }: { rows: readonly { label: string; value: ReactNode }[] }) {
  return (
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-2">
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-[13px] leading-6 text-squarage-black/60">{row.label}</dt>
          <dd className="min-w-0 text-[15px] leading-6 break-words whitespace-pre-line text-squarage-black">{row.value}</dd>
        </div>
      ))}
    </dl>
  )
}
