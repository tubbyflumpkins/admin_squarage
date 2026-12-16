/**
 * Money is integer cents. Typed amounts are read digit by digit as text, never
 * through a float, so "19.99" is 1999 cents exactly.
 */

// Optional $, then whole dollars (plain, or grouped by commas in threes) with an optional dot and up
// to two cent digits ("$1,850." is whole dollars), or only a dot and one or two cent digits (".50")
const AMOUNT = /^\$?(?:(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{0,2}))?|\.(\d{1,2}))$/

/** Cents for a typed amount like "$1,850.50"; null when it is empty or not an amount. */
export function parseMoney(text: string): number | null {
  const match = AMOUNT.exec(text.trim())
  if (!match) return null
  const dollars = (match[1] ?? '0').replace(/,/g, '')
  const cents = (match[2] ?? match[3] ?? '').padEnd(2, '0')
  const total = Number(dollars + cents)
  return Number.isSafeInteger(total) ? total : null
}

/** "$1,850", or "$692.16" when there are cents; `cents: 'always'` shows them even when zero. */
export function formatMoney(cents: number, opts: { cents?: 'auto' | 'always' } = {}): string {
  const whole = Math.round(cents)
  const sign = whole < 0 ? '-' : ''
  const abs = Math.abs(whole)
  const dollars = Math.floor(abs / 100).toLocaleString('en-US')
  const rest = abs % 100
  const showCents = opts.cents === 'always' || rest !== 0
  return `${sign}$${dollars}${showCents ? `.${String(rest).padStart(2, '0')}` : ''}`
}
