import type { ReactNode } from 'react'

/** The tints a Pill comes in. Kit only: `PillMenu` wears the same ones. */
export const pillTones = {
  neutral: 'bg-gray-100 text-squarage-black/70',
  green: 'bg-squarage-green/10 text-squarage-green',
  orange: 'bg-squarage-orange/10 text-squarage-orange',
  red: 'bg-squarage-red/10 text-squarage-red',
  blue: 'bg-squarage-blue/10 text-squarage-blue',
}
export type PillTone = keyof typeof pillTones

/** A Pill's shape, whatever its tint. Kit only: `PillMenu`'s button is this shape too, so the two read as one thing. */
export const pillShape = 'inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[12px] font-medium'

/** A small round status tag: a soft tint, no outline. */
export default function Pill({
  tone = 'neutral',
  children,
}: {
  tone?: PillTone
  children: ReactNode
}) {
  return (
    <span className={`${pillShape} ${pillTones[tone]}`}>
      {children}
    </span>
  )
}
