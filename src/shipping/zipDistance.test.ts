import { CALIFORNIA_ZIP_CENTRES, ZIP_CENTRES_SOURCE } from './californiaZips'
import { zip5, zipDistanceMiles } from './zipDistance'

// The expected figures are worked out from the cities' own published coordinates (the two city halls), not from
// the table: Los Angeles City Hall 34.0537, -118.2428; Pasadena City Hall 34.1478, -118.1445; San Diego 32.7157, -117.1611.

test('downtown Los Angeles to downtown San Diego is about 111.5 miles, within a mile', () => {
  const miles = zipDistanceMiles('90012', '92101')
  expect(miles).not.toBe('unknown')
  expect(Math.abs((miles as number) - 111.5)).toBeLessThan(1)
})

test('Los Angeles to Pasadena is about 8.6 miles, within a mile', () => {
  expect(Math.abs((zipDistanceMiles('90012', '91101') as number) - 8.6)).toBeLessThan(1)
})

test('a ZIP to itself is 0, and the distance is the same both ways', () => {
  expect(zipDistanceMiles('90012', '90012')).toBe(0)
  expect(zipDistanceMiles('90012', '91101')).toBe(zipDistanceMiles('91101', '90012'))
})

test('a ZIP+4 is its five digits; a ZIP that is not in the table, or not a ZIP, is unknown', () => {
  expect(zipDistanceMiles('90012-1234', '91101')).toBe(zipDistanceMiles('90012', '91101'))
  expect(zipDistanceMiles('78701', '90012')).toBe('unknown') // Austin
  expect(zipDistanceMiles('90012', '78701')).toBe('unknown')
  expect(zipDistanceMiles('00000', '90012')).toBe('unknown')
  expect(zipDistanceMiles('9001', '90012')).toBe('unknown')
  expect(zipDistanceMiles('', '')).toBe('unknown')
  expect(zip5(' 90012 ')).toBe('90012')
  expect(zip5('9001a')).toBeNull()
})

test('the table is California only, one line per ZIP, with its source named', () => {
  const lines = CALIFORNIA_ZIP_CENTRES.trim().split('\n')
  expect(lines.length).toBeGreaterThan(1500)
  expect(new Set(lines.map((line) => line.split(',')[0])).size).toBe(lines.length)
  for (const line of lines) {
    const [zip, lat, lon] = line.split(',')
    expect(zip).toMatch(/^9[0-6]\d{3}$/)
    expect(Number(lat)).toBeGreaterThan(32)
    expect(Number(lat)).toBeLessThan(42.1)
    expect(Number(lon)).toBeLessThan(-114)
    expect(Number(lon)).toBeGreaterThan(-124.6)
  }
  expect(ZIP_CENTRES_SOURCE).toEqual({ year: 2025, fetched: '2026-12-16' })
})
