import { dayOfStoredDate, storedDateOfDay } from './dates'

test.each(['2026-03-05T00:00:00Z', '2026-03-05T19:00:00Z', '2026-03-05T20:00:00Z'])('a date stored at %s reads as 2026-03-05', (at) => {
  expect(dayOfStoredDate(new Date(at))).toBe('2026-03-05')
})

test('no stored date is no day', () => {
  expect(dayOfStoredDate(null)).toBeNull()
})

test('a day is stored at noon UTC', () => {
  expect(storedDateOfDay('2026-03-05').toISOString()).toBe('2026-03-05T12:00:00.000Z')
})

test.each(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30', '2026-05-31', '2026-06-30', '2026-07-31', '2026-08-31', '2026-09-30', '2026-10-31', '2026-11-30', '2026-12-31'])(
  '%s comes back as itself',
  (day) => expect(dayOfStoredDate(storedDateOfDay(day))).toBe(day),
)
