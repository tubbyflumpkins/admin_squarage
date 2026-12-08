import { parseCalendarAddress, visibleRange } from './range'

test('a month shows whole weeks, Monday first', () => {
  expect(visibleRange('month', '2026-12-09')).toEqual({ from: '2026-11-30', to: '2027-01-03' })
  // Feb 2027 starts on a Monday and ends on a Sunday: four rows exactly
  expect(visibleRange('month', '2027-02-14')).toEqual({ from: '2027-02-01', to: '2027-02-28' })
  // Aug 2026 starts on a Saturday: six rows
  expect(visibleRange('month', '2026-08-20')).toEqual({ from: '2026-07-27', to: '2026-09-06' })
})
test('a week is Monday to Sunday', () => {
  expect(visibleRange('week', '2026-12-09')).toEqual({ from: '2026-12-07', to: '2026-12-13' })
  expect(visibleRange('week', '2027-01-01')).toEqual({ from: '2026-12-28', to: '2027-01-03' })
})
test('the address: month and today by default, a bad value falls back and never throws', () => {
  const today = '2026-12-07'
  expect(parseCalendarAddress({}, today)).toEqual({ view: 'month', day: today })
  expect(parseCalendarAddress({ view: 'week', day: '2027-01-15' }, today)).toEqual({ view: 'week', day: '2027-01-15' })
  expect(parseCalendarAddress({ view: 'year', day: '2027-02-30' }, today)).toEqual({ view: 'month', day: today })
  expect(parseCalendarAddress({ view: ['week', 'month'], day: ['x'] }, today)).toEqual({ view: 'week', day: today })
  expect(parseCalendarAddress({ day: '<script>' }, today)).toEqual({ view: 'month', day: today })
})
