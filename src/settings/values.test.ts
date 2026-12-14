import { PAY_BY_BANK_KEY, STRIPE_TAX_KEY, SWITCH_OFF, SWITCH_ON, payByBankOn, stripeTaxOn } from './values'

test('the Stripe switches are stored under stripe_tax and pay_by_bank, as true or false', () => {
  expect(STRIPE_TAX_KEY).toBe('stripe_tax')
  expect(PAY_BY_BANK_KEY).toBe('pay_by_bank')
  expect([SWITCH_ON, SWITCH_OFF]).toEqual(['true', 'false'])
})

test('Stripe Tax is on only when stored on; unset is off', () => {
  expect(stripeTaxOn('true')).toBe(true)
  expect(stripeTaxOn(' true ')).toBe(true)
  expect(stripeTaxOn('false')).toBe(false)
  expect(stripeTaxOn(null)).toBe(false)
  expect(stripeTaxOn(undefined)).toBe(false)
})

test('pay by bank is off only when stored off; unset is on', () => {
  expect(payByBankOn('false')).toBe(false)
  expect(payByBankOn(' false ')).toBe(false)
  expect(payByBankOn('true')).toBe(true)
  expect(payByBankOn(null)).toBe(true)
  expect(payByBankOn(undefined)).toBe(true)
})

test('a switch holding junk reads as its default', () => {
  for (const junk of ['', 'TRUE', 'False', 'yes', 'no', '1', '0', 'on', 'off', 'truee', 'true false']) {
    expect(stripeTaxOn(junk)).toBe(false)
    expect(payByBankOn(junk)).toBe(true)
  }
})
