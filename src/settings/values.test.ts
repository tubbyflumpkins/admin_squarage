import * as values from './values'
import { STRIPE_TAX_KEY, SWITCH_OFF, SWITCH_ON, stripeTaxOn } from './values'

test('the Stripe Tax switch is stored under stripe_tax, as true or false; there is no bank switch any more', () => {
  expect(STRIPE_TAX_KEY).toBe('stripe_tax')
  expect([SWITCH_ON, SWITCH_OFF]).toEqual(['true', 'false'])
  expect(Object.keys(values)).not.toContain('PAY_BY_BANK_KEY')
  expect(Object.keys(values)).not.toContain('payByBankOn')
})

test('Stripe Tax is on only when stored on; unset is off', () => {
  expect(stripeTaxOn('true')).toBe(true)
  expect(stripeTaxOn(' true ')).toBe(true)
  expect(stripeTaxOn('false')).toBe(false)
  expect(stripeTaxOn(null)).toBe(false)
  expect(stripeTaxOn(undefined)).toBe(false)
})

test('a switch holding junk reads as its default', () => {
  for (const junk of ['', 'TRUE', 'False', 'yes', 'no', '1', '0', 'on', 'off', 'truee', 'true false']) {
    expect(stripeTaxOn(junk)).toBe(false)
  }
})
