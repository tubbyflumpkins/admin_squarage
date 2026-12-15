import { addDays, timeOfInstant, addMonths, compareDays, countDays, dayOfInstant, daysBetween, endOfMonth, endOfWeek, formatDay, formatLongDay, formatMonth, formatTime, formatWeek, isDay, shortMonth, startOfMonth, startOfWeek, todayInStudio, weekdayOf } from './days'

test('today is the studio day, not the server day', () => { expect(todayInStudio(new Date('2026-12-07T05:30:00Z'))).toBe('2026-12-06'); expect(todayInStudio(new Date('2026-12-07T08:30:00Z'))).toBe('2026-12-07'); expect(todayInStudio(new Date('2026-07-01T06:59:00Z'))).toBe('2026-06-30') })
test('formatDay', () => { const t = '2026-12-06'; expect(formatDay('2026-12-06', t)).toBe('Today'); expect(formatDay('2026-12-07', t)).toBe('Tomorrow'); expect(formatDay('2026-12-13', t)).toBe('Dec 13'); expect(formatDay('2026-10-31', t)).toBe('Oct 31'); expect(formatDay('2027-01-15', t)).toBe('Jan 15, 2027') })

test('addDays steps across a month end, a leap day, a year end and both daylight-saving changes', () => {
  expect(addDays('2026-01-31', 1)).toBe('2026-02-01')
  expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
  expect(addDays('2028-02-29', 1)).toBe('2028-03-01')
  expect(addDays('2027-02-28', 1)).toBe('2027-03-01')
  expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
  expect(addDays('2027-01-01', -1)).toBe('2026-12-31')
  // The clocks change in the studio on 2026-03-08 and 2026-11-01
  expect(addDays('2026-03-07', 1)).toBe('2026-03-08')
  expect(addDays('2026-03-08', 1)).toBe('2026-03-09')
  expect(addDays('2026-10-31', 1)).toBe('2026-11-01')
  expect(addDays('2026-11-01', 1)).toBe('2026-11-02')
  expect(addDays('2026-03-01', 14)).toBe('2026-03-15')
  expect(addDays('2026-12-06', 0)).toBe('2026-12-06')
  expect(addDays('2026-12-06', 365)).toBe('2027-12-06')
})
test('compareDays', () => { expect(compareDays('2026-12-06', '2026-12-07')).toBe(-1); expect(compareDays('2026-12-07', '2026-12-07')).toBe(0); expect(compareDays('2027-01-01', '2026-12-31')).toBe(1); expect(compareDays('2026-02-10', '2026-10-02')).toBe(-1) })
test('weeks start on Monday and end on Sunday', () => {
  expect(startOfWeek('2026-12-07')).toBe('2026-12-07') // a Monday
  expect(startOfWeek('2026-12-06')).toBe('2026-11-30') // a Sunday
  expect(endOfWeek('2026-12-06')).toBe('2026-12-06')
  expect(endOfWeek('2026-12-07')).toBe('2026-12-13')
  expect(startOfWeek('2027-01-01')).toBe('2026-12-28') // across a year end
  expect(endOfWeek('2026-12-30')).toBe('2027-01-03')
  expect(startOfWeek('2028-03-01')).toBe('2028-02-28') // across a leap day
  expect(endOfWeek('2028-02-28')).toBe('2028-03-05')
  expect(startOfWeek('2026-03-10')).toBe('2026-03-09') // the week the clocks go forward
  expect(endOfWeek('2026-03-04')).toBe('2026-03-08')
  expect(startOfWeek('2026-11-01')).toBe('2026-10-26') // the day the clocks go back, a Sunday
})
test('dayOfInstant is the studio day a moment falls on', () => {
  expect(dayOfInstant(new Date('2026-12-07T07:59:00Z'))).toBe('2026-12-06')
  expect(dayOfInstant(new Date('2026-12-07T08:00:00Z'))).toBe('2026-12-07')
  // Daylight saving: midnight in the studio is 07:00 UTC in summer, 08:00 in winter
  expect(dayOfInstant(new Date('2026-03-08T07:59:00Z'))).toBe('2026-03-07')
  expect(dayOfInstant(new Date('2026-03-08T08:00:00Z'))).toBe('2026-03-08')
  expect(dayOfInstant(new Date('2026-11-01T06:59:00Z'))).toBe('2026-10-31')
  expect(dayOfInstant(new Date('2026-11-01T07:00:00Z'))).toBe('2026-11-01')
  expect(dayOfInstant(new Date('2027-01-01T07:59:00Z'))).toBe('2026-12-31')
})
test('isDay accepts only real calendar dates written YYYY-MM-DD', () => {
  for (const ok of ['2026-12-06', '2028-02-29', '2026-01-31', '2026-12-31']) expect(isDay(ok)).toBe(true)
  for (const bad of ['2027-02-29', '2026-02-30', '2026-04-31', '2026-13-01', '2026-00-10', '2026-12-00', '2026-12-6', '26-12-06', '2026/12/06', '2026-12-06T00:00', ' 2026-12-06', '', 'today']) expect(isDay(bad)).toBe(false)
})

test('addMonths moves the month and clamps the day to its length', () => {
  expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
  expect(addMonths('2028-01-31', 1)).toBe('2028-02-29')
  expect(addMonths('2026-03-31', -1)).toBe('2026-02-28')
  expect(addMonths('2026-12-09', 1)).toBe('2027-01-09')
  expect(addMonths('2026-01-15', -1)).toBe('2025-12-15')
  expect(addMonths('2026-05-31', 13)).toBe('2027-06-30')
  expect(addMonths('2026-12-09', 0)).toBe('2026-12-09')
})
test('startOfMonth and endOfMonth', () => {
  expect(startOfMonth('2026-12-09')).toBe('2026-12-01')
  expect(endOfMonth('2026-12-09')).toBe('2026-12-31')
  expect(endOfMonth('2027-02-10')).toBe('2027-02-28')
  expect(endOfMonth('2028-02-10')).toBe('2028-02-29')
  expect(endOfMonth('2026-04-01')).toBe('2026-04-30')
})
test('daysBetween lists every day, both ends included; none when the end comes first', () => {
  expect(daysBetween('2026-12-30', '2027-01-02')).toEqual(['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'])
  expect(daysBetween('2026-12-09', '2026-12-09')).toEqual(['2026-12-09'])
  expect(daysBetween('2026-12-10', '2026-12-09')).toEqual([])
})
test('countDays is the whole days from one day to another', () => {
  expect(countDays('2026-12-09', '2026-12-09')).toBe(0)
  expect(countDays('2026-12-09', '2027-01-03')).toBe(25)
  expect(countDays('2026-12-09', '2026-12-01')).toBe(-8)
  expect(countDays('2026-03-07', '2026-03-09')).toBe(2)
})
test('weekdayOf counts from Monday', () => {
  expect(weekdayOf('2026-12-07')).toBe(0)
  expect(weekdayOf('2026-12-09')).toBe(2)
  expect(weekdayOf('2026-12-13')).toBe(6)
})
test('formatTime', () => {
  expect(formatTime('14:30')).toBe('2:30pm')
  expect(formatTime('09:00')).toBe('9am')
  expect(formatTime('00:00')).toBe('12am')
  expect(formatTime('12:00')).toBe('12pm')
  expect(formatTime('12:05')).toBe('12:05pm')
  expect(formatTime('23:59')).toBe('11:59pm')
})
test('formatMonth, formatLongDay and formatWeek', () => {
  expect(formatMonth('2026-12-09')).toBe('December 2026')
  expect(formatMonth('2027-01-01')).toBe('January 2027')
  expect(formatLongDay('2026-12-09')).toBe('Wednesday, December 9')
  expect(formatWeek('2026-12-07')).toBe('Dec 7 to 13, 2026')
  expect(formatWeek('2026-11-30')).toBe('Nov 30 to Dec 6, 2026')
  expect(formatWeek('2026-12-28')).toBe('Dec 28, 2026 to Jan 3, 2027')
})

test('shortMonth names a month of the year short', () => { expect([1, 2, 12].map(shortMonth)).toEqual(['Jan', 'Feb', 'Dec']) })

test('timeOfInstant: the studio\'s time of day at a moment, as HH:MM', () => {
  expect(timeOfInstant(new Date('2026-12-15T22:05:00Z'))).toBe('14:05')
  expect(timeOfInstant(new Date('2026-12-15T08:00:00Z'))).toBe('00:00')
  expect(timeOfInstant(new Date('2026-07-01T19:30:00Z'))).toBe('12:30')
})
