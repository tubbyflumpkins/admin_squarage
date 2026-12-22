import { addressFieldsOf, addressFromText, addressLines, noAddress, sameFields } from './address'

const stored = { name: 'Sam Example', address: { line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'TX', postal_code: '78701', country: 'US' } }
const fields = { shipName: 'Sam Example', line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'TX', postalCode: '78701' }

describe('addressFromText', () => {
  test('reads the shape the website and the form write: street lines, then "City, ST 90012"', () => {
    expect(addressFromText('12 Invented Street\nAustin, TX 78701')).toEqual({ line1: '12 Invented Street', line2: '', city: 'Austin', state: 'TX', postalCode: '78701' })
    expect(addressFromText('12 Invented Street\nApt 4\nAustin, TX 78701-1234')).toEqual({ line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'TX', postalCode: '78701-1234' })
    expect(addressFromText('  12 Invented Street \n\n New York,  ny 10001 ')).toEqual({ line1: '12 Invented Street', line2: '', city: 'New York', state: 'NY', postalCode: '10001' })
  })

  test('reads one line with commas', () => {
    expect(addressFromText('12 Invented Street, Austin, TX 78701')).toEqual({ line1: '12 Invented Street', line2: '', city: 'Austin', state: 'TX', postalCode: '78701' })
    expect(addressFromText('12 Invented Street, Apt 4, Austin, TX 78701')).toEqual({ line1: '12 Invented Street', line2: 'Apt 4', city: 'Austin', state: 'TX', postalCode: '78701' })
  })

  test('guesses nothing: a text of another shape is not an address', () => {
    for (const text of ['', 'Austin', 'the blue house past the bridge', '12 Invented Street\nAustin', '12 Invented Street\nAustin, Texas 78701', '12 Invented Street\nAustin, TX', 'a\nb\nc\nAustin, TX 78701', 'a, b, c, d, Austin, TX 78701']) {
      expect(addressFromText(text)).toBeNull()
    }
  })
})

describe('addressFieldsOf', () => {
  test('the stored address as data fills the fields, the name it goes to with them', () => {
    expect(addressFieldsOf(stored, 'anything typed before', 'Sam E.')).toEqual(fields)
  })

  test('a stored address with no name, or no second line, goes to the customer and leaves line 2 empty', () => {
    expect(addressFieldsOf({ name: '', address: { line1: '1 Main St', city: 'Austin', state: 'TX', postal_code: '78701' } }, '', 'Sam E.')).toEqual({ shipName: 'Sam E.', line1: '1 Main St', line2: '', city: 'Austin', state: 'TX', postalCode: '78701' })
  })

  test('with no address as data, an older text that is plainly an address fills them; any other leaves them empty', () => {
    expect(addressFieldsOf(null, '12 Invented Street\nApt 4\nAustin, TX 78701', 'Sam Example')).toEqual(fields)
    expect(addressFieldsOf(null, 'the blue house', 'Sam E.')).toEqual({ shipName: 'Sam E.', line1: '', line2: '', city: '', state: '', postalCode: '' })
    expect(addressFieldsOf(null, '', 'Sam E.')).toEqual({ shipName: 'Sam E.', line1: '', line2: '', city: '', state: '', postalCode: '' })
  })
})

test('noAddress is every address field empty; the name it goes to does not count', () => {
  expect(noAddress({ line1: '', line2: ' ', city: '', state: '', postalCode: '' })).toBe(true)
  expect(noAddress({ line1: '', line2: '', city: '', state: '', postalCode: '78701' })).toBe(false)
})

test('sameFields compares every part and the name, trimmed', () => {
  expect(sameFields(fields, { ...fields, line1: ' 12 Invented Street ' })).toBe(true)
  for (const key of ['shipName', 'line1', 'line2', 'city', 'state', 'postalCode'] as const) expect(sameFields(fields, { ...fields, [key]: 'other' })).toBe(false)
})

describe('addressLines', () => {
  test('the address as data, a line each; the name only when it is not the customer\'s', () => {
    expect(addressLines(stored, '', 'Sam Example')).toEqual(['12 Invented Street', 'Apt 4', 'Austin, TX 78701'])
    expect(addressLines(stored, '', 'Alex Buyer')).toEqual(['Sam Example', '12 Invented Street', 'Apt 4', 'Austin, TX 78701'])
    expect(addressLines({ name: '', address: { line1: '1 Main St', city: 'Austin', state: 'TX', postal_code: '78701' } }, '', 'Sam E.')).toEqual(['1 Main St', 'Austin, TX 78701'])
  })

  test('with no address as data, the text it has as typed; none is no lines', () => {
    expect(addressLines(null, 'the blue house\n past the bridge', 'Sam E.')).toEqual(['the blue house', 'past the bridge'])
    expect(addressLines(null, ' ', 'Sam E.')).toEqual([])
  })
})
