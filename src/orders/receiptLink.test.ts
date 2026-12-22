import { receiptLinkFrom } from './receiptLink'

test('the receipt link is the order\'s own page on the website', () => {
  expect(receiptLinkFrom('AbC_123-xyz', 'https://www.squarage.test')).toEqual({ address: 'https://www.squarage.test/order/AbC_123-xyz' })
})

test('with no token there is no link, and with no website address it cannot be shown: each says which', () => {
  expect(receiptLinkFrom(null, 'https://www.squarage.test')).toEqual({ address: null, why: 'no_link' })
  expect(receiptLinkFrom(undefined, 'https://www.squarage.test')).toEqual({ address: null, why: 'no_link' })
  expect(receiptLinkFrom('', 'https://www.squarage.test')).toEqual({ address: null, why: 'no_link' })
  expect(receiptLinkFrom('AbC', null)).toEqual({ address: null, why: 'no_site' })
})

test('a token is written into the address as one piece of its path', () => {
  expect(receiptLinkFrom('a/b?c', 'https://www.squarage.test')).toEqual({ address: 'https://www.squarage.test/order/a%2Fb%3Fc' })
})
