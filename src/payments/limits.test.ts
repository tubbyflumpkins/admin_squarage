import { TOO_MANY_TRIES, TOO_MANY_TRIES_HOUR, payLimits } from './limits'

const TOKEN = 'e2eInventedPayTokenAAA'
const OTHER = 'e2eInventedPayTokenBBB'
const MINUTE = 60_000

test('the words a refused visitor reads', () => {
  expect(TOO_MANY_TRIES).toBe('Too many tries. Wait a minute and try again.')
  expect(TOO_MANY_TRIES_HOUR).toBe('Too many tries. Try again in an hour.')
})

test('a refusal says which limit it met and how long is left, in whole seconds', () => {
  const limits = payLimits()
  for (let i = 0; i < 5; i++) limits.checkout('ip-a', TOKEN, 1_000)
  expect(limits.checkout('ip-a', TOKEN, 31_000)).toEqual({ words: TOO_MANY_TRIES, retryAfterSeconds: 30 })
  for (let i = 0; i < 15; i++) limits.checkout(`ip-${i}`, TOKEN, 1_000)
  expect(limits.checkout('ip-z', TOKEN, 1_000 + 20 * MINUTE + 500)).toEqual({ words: TOO_MANY_TRIES_HOUR, retryAfterSeconds: 40 * 60 })
})

test('Pay: five a minute from one address, then refused until the minute is out', () => {
  const limits = payLimits()
  for (let i = 0; i < 5; i++) expect(limits.checkout('ip-a', TOKEN, 1_000 + i)).toBeNull()
  expect(limits.checkout('ip-a', OTHER, 2_000)).not.toBeNull()
  expect(limits.checkout('ip-b', TOKEN, 2_000)).toBeNull()
  expect(limits.checkout('ip-a', TOKEN, 1_001 + MINUTE)).toBeNull()
})

test('Pay: twenty an hour for one link, from any number of addresses', () => {
  const limits = payLimits()
  for (let i = 0; i < 20; i++) expect(limits.checkout(`ip-${i}`, TOKEN, 1_000)).toBeNull()
  expect(limits.checkout('ip-new', TOKEN, 2_000)).not.toBeNull()
  expect(limits.checkout('ip-new', OTHER, 2_000)).toBeNull()
  expect(limits.checkout('ip-newer', TOKEN, 1_000 + 59 * MINUTE)).not.toBeNull()
  expect(limits.checkout('ip-newer', TOKEN, 1_001 + 60 * MINUTE)).toBeNull()
})

test('an address refused for its own count does not use up the link\'s', () => {
  const limits = payLimits()
  for (let i = 0; i < 5; i++) limits.checkout('ip-a', `e2eInventedPayToken${i}xx`, 1_000)
  for (let i = 0; i < 10; i++) expect(limits.checkout('ip-a', TOKEN, 2_000)).not.toBeNull()
  for (let i = 0; i < 20; i++) expect(limits.checkout(`ip-${i}`, TOKEN, 3_000)).toBeNull()
})

test('the page: sixty a minute from one address', () => {
  const limits = payLimits()
  for (let i = 0; i < 60; i++) expect(limits.page('ip-a', 1_000)).toBe(true)
  expect(limits.page('ip-a', 1_000)).toBe(false)
  expect(limits.page('ip-b', 1_000)).toBe(true)
  expect(limits.page('ip-a', 1_001 + MINUTE)).toBe(true)
})

test('the page and Pay are counted apart', () => {
  const limits = payLimits()
  for (let i = 0; i < 60; i++) limits.page('ip-a', 1_000)
  expect(limits.checkout('ip-a', TOKEN, 1_000)).toBeNull()
})
