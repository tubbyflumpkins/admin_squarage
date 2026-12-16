import type { ReactNode } from 'react'

const sizes = { sm: 'text-[13px]', md: 'text-[15px]', lg: 'text-[17px]' }
const tones = {
  default: 'text-squarage-black',
  muted: 'text-squarage-black/60',
  danger: 'text-squarage-red',
  green: 'text-squarage-green',
}
const weights = { regular: 'font-normal', medium: 'font-medium', bold: 'font-bold' }

/** Words. The only way code outside the kit styles them. `numeric` sets figures in even columns (amounts, counts). */
export default function Text({
  as: Tag = 'p',
  size = 'md',
  tone = 'default',
  weight = 'regular',
  numeric = false,
  children,
}: {
  as?: 'p' | 'span' | 'h2' | 'h3'
  size?: 'sm' | 'md' | 'lg'
  tone?: 'default' | 'muted' | 'danger' | 'green'
  weight?: 'regular' | 'medium' | 'bold'
  numeric?: boolean
  children: ReactNode
}) {
  return <Tag className={`${sizes[size]} ${tones[tone]} ${weights[weight]}${numeric ? ' tabular-nums' : ''}`}>{children}</Tag>
}
