// @vitest-environment node
import { refusalOf, refusesAddress, typeAndCodeOf } from './refusal'

/** An error shaped as the SDK's StripeError is: the fields by their names, and a message that quotes what was sent. */
const stripeError = (fields: Record<string, unknown>) => Object.assign(new Error('Invalid address: Test Customer, 1 Test St'), { name: 'StripeInvalidRequestError', ...fields })

describe('typeAndCodeOf', () => {
  test('the class, the type and the code, and nothing else: no param, no status, never the message', () => {
    const error = stripeError({ type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', code: 'resource_missing', param: 'collected_information[shipping_details][address][line1]', statusCode: 404 })
    expect(typeAndCodeOf(error)).toBe('StripeInvalidRequestError (type invalid_request_error, code resource_missing)')
    // where refusalOf, for the pay page's lines, also names the param and the status
    expect(refusalOf(error)).toBe('StripeInvalidRequestError (type invalid_request_error, code resource_missing, param collected_information[shipping_details][address][line1], HTTP 404)')
  })

  test('an error that is not Stripe\'s is its name alone; what is not an error is unknown', () => {
    expect(typeAndCodeOf(new TypeError('fetch failed for 1 Test St'))).toBe('TypeError')
    expect(typeAndCodeOf(Object.assign(new Error('x'), { name: 'NeonDbError' }))).toBe('NeonDbError')
    expect(typeAndCodeOf('a string with 1 Test St')).toBe('unknown error')
    expect(typeAndCodeOf(null)).toBe('unknown error')
  })

  test('a field that is not a short plain word is left out, so nothing typed by a person can ride in on one', () => {
    expect(typeAndCodeOf(stripeError({ rawType: 'Test Customer <test@example.test>', code: '1 Test St' }))).toBe('StripeInvalidRequestError')
    expect(typeAndCodeOf(stripeError({ name: 'A name with spaces', code: 'ok_code' }))).toBe('Error (code ok_code)')
  })
})

describe('refusesAddress', () => {
  test('an invalid request naming the shipping details, or a location Stripe Tax cannot tax: the address', () => {
    expect(refusesAddress(stripeError({ type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', param: 'collected_information[shipping_details][address][postal_code]' }))).toBe(true)
    expect(refusesAddress(stripeError({ type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', code: 'customer_tax_location_invalid' }))).toBe(true)
  })

  test('anything else is not the address: another param, a server error, a timeout, a plain error, a non-error', () => {
    expect(refusesAddress(stripeError({ type: 'StripeInvalidRequestError', rawType: 'invalid_request_error', param: 'line_items[0][price_data][unit_amount]' }))).toBe(false)
    expect(refusesAddress(stripeError({ type: 'StripeInvalidRequestError', rawType: 'invalid_request_error' }))).toBe(false)
    expect(refusesAddress(stripeError({ type: 'StripeAPIError', rawType: 'api_error', param: 'collected_information[shipping_details]', statusCode: 500 }))).toBe(false)
    expect(refusesAddress(stripeError({ type: 'StripeConnectionError', rawType: 'api_connection_error' }))).toBe(false)
    expect(refusesAddress(new Error('collected_information[shipping_details]'))).toBe(false)
    expect(refusesAddress('collected_information[shipping_details]')).toBe(false)
  })
})
