/** The least a bar above zero is drawn, so a small share never looks like none. */
const LEAST_PX = 2

/**
 * Horizontal bars, one per row, for how a whole splits up, such as money out by category: the name, a green bar
 * on a pale track (the largest row fills it), and the value written beside it by `format`. Rows are drawn in the
 * order given. A list to assistive tech, each item read as "Materials: $1,240". A value at or below zero draws
 * no bar. No gridlines or axis. Reads at phone width: the name column shrinks and long names are cut short.
 * No hooks: a server page can render it.
 */
export default function ShareBars({
  label,
  rows,
  format,
}: {
  label: string
  rows: readonly { label: string; value: number }[]
  format: (value: number) => string
}) {
  const largest = Math.max(0, ...rows.map((row) => row.value))
  return (
    <ul aria-label={label} className="flex flex-col gap-2">
      {rows.map((row) => {
        const width = largest > 0 && row.value > 0 ? (row.value / largest) * 100 : 0
        return (
          <li
            key={row.label}
            aria-label={`${row.label}: ${format(row.value)}`}
            className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-3 text-[13px] text-squarage-black"
          >
            <span aria-hidden="true" className="truncate">
              {row.label}
            </span>
            <span aria-hidden="true" className="h-2.5 rounded-full bg-gray-100">
              <span
                data-bar=""
                className="block h-full rounded-full bg-squarage-green"
                style={{ width: `${width}%`, minWidth: row.value > 0 ? LEAST_PX : 0 }}
              />
            </span>
            <span aria-hidden="true" className="text-right tabular-nums text-squarage-black/70">
              {format(row.value)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
