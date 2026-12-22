import { strangerAddresses } from './strangerAddresses'

test('an address with an accent or a plus and capitals is found', () => {
  expect(strangerAddresses('write to josé@x.com')).toEqual(['josé@x.com'])
  expect(strangerAddresses('A+b@Y.CO')).toEqual(['A+b@Y.CO'])
  expect(strangerAddresses('münchen@bücher.de')).toEqual(['münchen@bücher.de'])
})

test('an address only in an attribute is found: a mailto href, a title, an aria-label', () => {
  expect(strangerAddresses('<a href="mailto:real@person.com">Write</a>')).toEqual(['real@person.com'])
  expect(strangerAddresses('<span title="real@person.com">x</span>')).toEqual(['real@person.com'])
  expect(strangerAddresses("<b aria-label='real@person.com'>x</b>")).toEqual(['real@person.com'])
})

test('an invented address is allowed, in any case', () => {
  expect(strangerAddresses('a@example.test and B@EXAMPLE.TEST')).toEqual([])
  expect(strangerAddresses('<a href="mailto:a@example.test">a</a>')).toEqual([])
})

test("a font link's wght@400 and plain text are not addresses", () => {
  expect(strangerAddresses('family=Inter:wght@400;500;600;700&display=swap')).toEqual([])
  expect(strangerAddresses('Order #12, $4.50, Los Angeles')).toEqual([])
})

test('a real address next to an invented one is still found', () => {
  expect(strangerAddresses('a@example.test, real@person.com')).toEqual(['real@person.com'])
})

test('an address named as allowed (the run\'s own signed-in user) is let through, whole and in any case; its neighbours are not', () => {
  expect(strangerAddresses('x e2e-admin@example.com y', ['E2E-Admin@Example.com'])).toEqual([])
  expect(strangerAddresses('e2e-admin@example.com.evil.com', ['e2e-admin@example.com'])).toEqual(['e2e-admin@example.com.evil.com'])
  expect(strangerAddresses('other@example.com', ['e2e-admin@example.com'])).toEqual(['other@example.com'])
})
