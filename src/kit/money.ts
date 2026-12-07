/**
 * Money is integer cents. Typed amounts are read digit by digit as text, never
 * through a float, so "19.99" is 1999 cents exactly.
 */

// Optional $, whole dollars (plain, or grouped by commas in threes), optional one or two cent digits
const AMOUNT = /^\$?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/

/** Cents for a typed amount like "$1,850.50"; null when it is empty or not an amount. */
export function parseMoney(text: string): number | null {
  const match = AMOUNT.exec(text.trim())
  if (!match) return null
  const dollars = match[1].replace(/,/g, '')
  const cents = (match[2] ?? '').padEnd(2, '0')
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
