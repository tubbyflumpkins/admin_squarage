// The office's settings as stored: their keys, and how a stored value is read. Pure, no database: the pages'
// reads (queries.ts) and the carry-over script, which reads the table over its own connection, share these.

/** The settings row the lead time is stored in; saveLeadTime writes the same key. */
export const LEAD_TIME_KEY = 'lead_time_days'
/** The settings row that names who an order's build tasks go to; saveBuildOwner writes the same key. */
export const BUILD_OWNER_KEY = 'build_owner_id'
/** The Stripe switches (stage 5): whether Stripe works out the tax, and whether a customer may pay by bank. */
export const STRIPE_TAX_KEY = 'stripe_tax'
export const PAY_BY_BANK_KEY = 'pay_by_bank'
/** How a switch is stored: exactly one of these. */
export const SWITCH_ON = 'true'
export const SWITCH_OFF = 'false'

const DEFAULT_LEAD_TIME_DAYS = 30

/** The lead time a stored value means: a whole number of days from 1 to 365. Anything else, or no row, is 30. */
export function leadTimeDaysOf(stored: string | null | undefined): number {
  const value = stored?.trim() ?? ''
  const days = /^\d{1,3}$/.test(value) ? Number(value) : 0
  return days >= 1 && days <= 365 ? days : DEFAULT_LEAD_TIME_DAYS
}

/** A switch as stored: on or off when it holds SWITCH_ON or SWITCH_OFF (trimmed), otherwise, unset included, its default. */
function switchOf(stored: string | null | undefined, unset: boolean): boolean {
  const value = stored?.trim()
  return value === SWITCH_ON ? true : value === SWITCH_OFF ? false : unset
}

/** Whether Stripe works out the tax. Off unless stored on: it collects nothing until the studio's registrations are in Stripe. */
export function stripeTaxOn(stored: string | null | undefined): boolean {
  return switchOf(stored, false)
}

/** Whether a customer may pay by bank (ACH Direct Debit). On unless stored off. */
export function payByBankOn(stored: string | null | undefined): boolean {
  return switchOf(stored, true)
}
