// What a failed call to Stripe was, for a log line. Pure: it reads the fields the SDK's StripeError carries
// (docs.stripe.com/api/errors: type, code, param; the SDK adds the HTTP status and its own class name), by
// their names, so nothing here imports `stripe` (only stripe.ts may). Never Stripe's message: it can quote back
// what was sent, an email or an address among it. Never the request.

/** One field worth logging: a short word of letters, digits and `_ . - [ ]`, or nothing. */
function word(value: unknown): string | null {
  return typeof value === 'string' && /^[A-Za-z0-9_.[\]-]{1,100}$/.test(value) ? value : null
}

/**
 * The kind of a failure, for a log line: the SDK's error class (`StripeInvalidRequestError`) or the error's name,
 * then Stripe's error type, code and param and the HTTP status when present, as
 * `StripeInvalidRequestError (type invalid_request_error, code parameter_missing, param automatic_tax, HTTP 400)`.
 * A failure that is not Stripe's is its name alone (`Error`).
 */
export function refusalOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error'
  const fields = error as Error & { type?: unknown; rawType?: unknown; code?: unknown; param?: unknown; statusCode?: unknown }
  const kind = word(fields.type) ?? word(error.name) ?? 'Error'
  const details = [
    word(fields.rawType) && `type ${word(fields.rawType)}`,
    word(fields.code) && `code ${word(fields.code)}`,
    word(fields.param) && `param ${word(fields.param)}`,
    typeof fields.statusCode === 'number' && Number.isInteger(fields.statusCode) && `HTTP ${fields.statusCode}`,
  ].filter((detail): detail is string => typeof detail === 'string')
  return details.length > 0 ? `${kind} (${details.join(', ')})` : kind
}

/**
 * A shorter kind, for the website checkout's log lines: the SDK's error class (or the error's name), then
 * Stripe's error type and code when present, and nothing else, as `StripeInvalidRequestError (type
 * invalid_request_error, code resource_missing)`. No param (it can name an address field), no status, never the message.
 */
export function typeAndCodeOf(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error'
  const fields = error as Error & { type?: unknown; rawType?: unknown; code?: unknown }
  const kind = word(fields.type) ?? word(error.name) ?? 'Error'
  const details = [word(fields.rawType) && `type ${word(fields.rawType)}`, word(fields.code) && `code ${word(fields.code)}`].filter((detail): detail is string => typeof detail === 'string')
  return details.length > 0 ? `${kind} (${details.join(', ')})` : kind
}

/**
 * Whether Stripe refused the customer's ADDRESS itself (not the session or our request): an invalid request
 * (HTTP 400) naming the shipping details (`param` `collected_information[shipping_details]…`), or Stripe Tax saying
 * the location cannot be taxed (code `customer_tax_location_invalid`). Read by field name, as the rest here.
 * Anything else, a 500, a timeout, a refusal of something else, is not the address.
 */
export function refusesAddress(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  const fields = error as Error & { rawType?: unknown; type?: unknown; code?: unknown; param?: unknown; statusCode?: unknown }
  const invalid = fields.rawType === 'invalid_request_error' || fields.type === 'StripeInvalidRequestError'
  if (!invalid) return false
  return fields.code === 'customer_tax_location_invalid' || (typeof fields.param === 'string' && fields.param.startsWith('collected_information[shipping_details]'))
}
