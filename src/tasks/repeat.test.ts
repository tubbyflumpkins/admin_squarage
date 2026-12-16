import { nextDueDay } from './repeat'

test('monthly aims for the anchor day and clamps to the month', () => {
  expect(nextDueDay('2026-01-31', 'monthly', 31)).toBe('2026-02-28')
  expect(nextDueDay('2026-02-28', 'monthly', 31)).toBe('2026-03-31')
  expect(nextDueDay('2028-01-31', 'monthly', 31)).toBe('2028-02-29')
  expect(nextDueDay('2026-04-15', 'monthly', 15)).toBe('2026-05-15')
  expect(nextDueDay('2026-12-31', 'monthly', 31)).toBe('2027-01-31')
})

test('weekly adds seven days, across a clock change', () => {
  expect(nextDueDay('2026-03-06', 'weekly', 6)).toBe('2026-03-13')
  expect(nextDueDay('2026-12-28', 'weekly', 28)).toBe('2027-01-04')
})

test('quarterly is three months on', () => {
  expect(nextDueDay('2026-11-30', 'quarterly', 30)).toBe('2027-02-28')
  expect(nextDueDay('2026-04-15', 'quarterly', 15)).toBe('2026-07-15')
})

test('yearly is a year on, Feb 29 falling to Feb 28', () => {
  expect(nextDueDay('2028-02-29', 'yearly', 29)).toBe('2029-02-28')
  expect(nextDueDay('2029-02-28', 'yearly', 29)).toBe('2030-02-28')
  expect(nextDueDay('2027-02-28', 'yearly', 29)).toBe('2028-02-29')
})

test('the four repeats are the tasks table check', async () => {
  const { TASK_REPEATS } = await import('@/db/schema')
  const { REPEATS } = await import('./repeat')
  expect([...REPEATS]).toEqual([...TASK_REPEATS])
})
