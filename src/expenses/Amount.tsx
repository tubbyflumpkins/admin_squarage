import { formatMoney } from '@/kit/money'
import Text from '@/kit/Text'
import { directionOf } from './expense'

/**
 * A stored cost as the list shows it: the amount without a sign, to the cent. Money in is green with a leading
 * "+", and a screen reader hears "Money in", so it is never told by colour alone. Money out has no sign.
 */
export default function Amount({ costCents }: { costCents: number }) {
  const amount = formatMoney(Math.abs(costCents), { cents: 'always' })
  if (directionOf(costCents) === 'out') return <Text as="span" numeric>{amount}</Text>
  return (
    <Text as="span" numeric tone="green">
      <span className="sr-only">Money in:</span>{' '}
      <span aria-hidden="true">+</span>
      {amount}
    </Text>
  )
}
