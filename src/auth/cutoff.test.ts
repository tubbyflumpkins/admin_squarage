import { sessionStillValid } from './cutoff'

const cutoff = new Date('2026-12-10T12:00:00.000Z')

test('no cutoff is valid, whatever the token holds', () => {
  expect(sessionStillValid(undefined, null)).toBe(true)
  expect(sessionStillValid(0, null)).toBe(true)
  expect(sessionStillValid(cutoff.getTime(), null)).toBe(true)
})

test('a token with no stamp, for a user with a cutoff, is not valid', () => {
  expect(sessionStillValid(undefined, cutoff)).toBe(false)
})

test('a stamp one millisecond before the cutoff is not valid', () => {
  expect(sessionStillValid(cutoff.getTime() - 1, cutoff)).toBe(false)
})

test('a stamp equal to the cutoff, or after it, is valid', () => {
  expect(sessionStillValid(cutoff.getTime(), cutoff)).toBe(true)
  expect(sessionStillValid(cutoff.getTime() + 1, cutoff)).toBe(true)
})

test('a stamp that is not a real number is not valid against a cutoff', () => {
  expect(sessionStillValid(Number.NaN, cutoff)).toBe(false)
})
