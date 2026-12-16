import { STATE_OPTIONS, US_STATES, stateName } from './states'

test('the states are the fifty and DC, once each, by two capital letters', () => {
  expect(US_STATES).toHaveLength(51)
  expect(new Set(US_STATES.map(([code]) => code)).size).toBe(51)
  for (const [code] of US_STATES) expect(code).toMatch(/^[A-Z]{2}$/)
  expect(US_STATES.some(([code]) => code === 'DC')).toBe(true)
  expect(STATE_OPTIONS.find((option) => option.value === 'CA')?.label).toBe('California (CA)')
  expect(stateName('ca')).toBe('California')
  expect(stateName('ZZ')).toBe('ZZ')
})
