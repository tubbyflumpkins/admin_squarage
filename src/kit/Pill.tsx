import type { ReactNode } from 'react'

const tones = {
  neutral: 'bg-gray-100 text-squarage-black/70',
  green: 'bg-squarage-green/10 text-squarage-green',
  orange: 'bg-squarage-orange/10 text-squarage-orange',
  red: 'bg-squarage-red/10 text-squarage-red',
  blue: 'bg-squarage-blue/10 text-squarage-blue',
}

/** A small round status tag: a soft tint, no outline. */
export default function Pill({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'green' | 'orange' | 'red' | 'blue'
  children: ReactNode
}) {
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[12px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  )
}
