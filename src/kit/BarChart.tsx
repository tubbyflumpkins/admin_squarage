import { focusRing } from './pillClasses'

const TONES = { green: 'bg-squarage-green', neutral: 'bg-gray-400' }

/** The least a bar above zero is drawn, so a small value never looks like none. */
const LEAST_PX = 2

/**
 * Grouped vertical bars, such as revenue beside expenses for each month. Every series shares one scale from a
 * zero baseline (the largest value of any series is the full height); there are no gridlines or axis numbers.
 * Each bar is named for a screen reader ("Revenue, Mar: $375"); a sighted person reads a group's values in a
 * small panel on hover, or on focus (each group is a tab stop), held to the chart's own width: the first half's
 * panels open rightward from their group, the rest leftward. A legend names the series. Values below zero
 * are drawn flat; zero everywhere draws flat bars. No hooks: a server page can render it.
 */
export default function BarChart({
  label,
  series,
  groups,
  format,
}: {
  label: string
  series: readonly { name: string; tone: 'green' | 'neutral' }[]
  groups: readonly { label: string; values: readonly number[] }[]
  format: (value: number) => string
}) {
  const largest = Math.max(0, ...groups.flatMap((group) => group.values))
  const heightOf = (value: number) => (largest > 0 && value > 0 ? (value / largest) * 100 : 0)
  return (
    <figure aria-label={label} className="flex flex-col gap-4">
      <ul aria-label="Legend" className="flex gap-5">
        {series.map((s) => (
          <li key={s.name} className="flex items-center gap-2 text-[13px] text-squarage-black/70">
            <span aria-hidden="true" className={`size-2.5 rounded-[3px] ${TONES[s.tone]}`} />
            {s.name}
          </li>
        ))}
      </ul>
      <div className="flex">
        {groups.map((group, index) => (
          <div
            key={group.label}
            role="group"
            aria-label={group.label}
            tabIndex={0}
            className={`group relative flex min-w-0 flex-1 flex-col rounded-lg ${focusRing}`}
          >
            <div className="flex h-48 items-end justify-center gap-[2px] rounded-t-lg border-b border-gray-200 px-1.5 transition-colors group-hover:bg-squarage-black/[0.03]">
              {series.map((s, i) => {
                const value = group.values[i] ?? 0
                return (
                  <div
                    key={s.name}
                    role="img"
                    aria-label={`${s.name}, ${group.label}: ${format(value)}`}
                    className={`w-full max-w-7 rounded-t-[4px] ${TONES[s.tone]}`}
                    style={{ height: `${heightOf(value)}%`, minHeight: value > 0 ? LEAST_PX : 0 }}
                  />
                )
              })}
            </div>
            <span aria-hidden="true" className="pt-2 text-center text-[12px] text-squarage-black/60">
              {group.label}
            </span>
            <div
              aria-hidden="true"
              data-values=""
              className={`pointer-events-none invisible absolute top-2 z-10 flex flex-col ${index < groups.length / 2 ? 'left-0' : 'right-0'} gap-0.5 whitespace-nowrap rounded-xl border border-gray-200 bg-white px-3 py-2 text-[13px] text-squarage-black shadow-[0_4px_12px_rgba(51,51,51,0.08)] group-hover:visible group-focus-visible:visible`}
            >
              <span className="font-medium">{group.label}</span>
              {series.map((s, i) => (
                <span key={s.name} className="flex items-center justify-between gap-4">
                  <span className="flex items-center gap-1.5 text-squarage-black/70">
                    <span className={`size-2 rounded-[2px] ${TONES[s.tone]}`} />
                    {s.name}
                  </span>
                  <span className="tabular-nums">{format(group.values[i] ?? 0)}</span>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </figure>
  )
}
