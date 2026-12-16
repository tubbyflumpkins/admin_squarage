import type { ReactNode } from 'react'

/** What a list or card shows when it has nothing in it. */
export default function EmptyState({ title, hint, action }: { title: string; hint?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-1.5 px-6 py-10 text-center">
      <p className="text-[15px] font-medium text-squarage-black">{title}</p>
      {hint !== undefined && <p className="max-w-sm text-[13px] text-squarage-black/60">{hint}</p>}
      {action !== undefined && <div className="mt-3">{action}</div>}
    </div>
  )
}
