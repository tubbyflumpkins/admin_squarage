import type { ReactNode } from 'react'

/** The top of a page: its one h1, actions on the right, an optional line beneath. */
export default function PageHeader({
  title,
  actions,
  children,
}: {
  title: string
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <header className="mb-6 flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-[28px] font-bold text-squarage-black">{title}</h1>
        {actions !== undefined && <div className="flex items-center gap-2">{actions}</div>}
      </div>
      {children !== undefined && <div className="text-[15px] text-squarage-black/60">{children}</div>}
    </header>
  )
}
