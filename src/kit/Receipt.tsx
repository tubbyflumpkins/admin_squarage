/** One thing paid for: its title, a quiet detail under it ("2 × $450.00"), and what it comes to. */
export type ReceiptLine = { key: string; title: string; detail?: string; amount: string }

/** A sum under the lines: shipping, tax, the total (`strong`, drawn heavier). */
export type ReceiptTotal = { label: string; amount: string; strong?: boolean }

/**
 * What an order comes to, as a customer reads it: each line with its amount on the right, a thin line, then the
 * sums. Amounts are written by the caller (formatMoney) and set in even figures. A long title wraps beside its
 * amount, so it reads on a phone. The lines are a list named `label`; the sums a description list. No box of
 * its own: the parent puts it in a Card. No hooks: a server page renders it.
 */
export default function Receipt({ label, lines, totals }: { label: string; lines: readonly ReceiptLine[]; totals: readonly ReceiptTotal[] }) {
  return (
    <div className="flex flex-col gap-3">
      <ul aria-label={label} className="flex flex-col gap-3">
        {lines.map((line) => (
          <li key={line.key} className="flex items-start justify-between gap-4">
            <span className="flex min-w-0 flex-col">
              <span className="text-[15px] leading-6 break-words text-squarage-black">{line.title}</span>
              {line.detail !== undefined && <span className="text-[13px] leading-5 text-squarage-black/60 tabular-nums">{line.detail}</span>}
            </span>
            <span className="shrink-0 text-[15px] leading-6 text-squarage-black tabular-nums">{line.amount}</span>
          </li>
        ))}
      </ul>
      {totals.length > 0 && (
        <dl className="flex flex-col gap-1.5 border-t border-gray-200 pt-3">
          {totals.map((total) => (
            <div key={total.label} className="flex items-baseline justify-between gap-4">
              <dt className={total.strong ? 'text-[15px] font-bold text-squarage-black' : 'text-[13px] text-squarage-black/60'}>{total.label}</dt>
              <dd className={`${total.strong ? 'text-[17px] font-bold' : 'text-[15px]'} text-squarage-black tabular-nums`}>{total.amount}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  )
}
