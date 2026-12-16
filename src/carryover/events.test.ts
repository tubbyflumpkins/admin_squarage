import { mapEvent, pastEventFormLimits, type OldEvent } from './events'

const event: OldEvent = {
  id: 'event-1',
  title: 'Market',
  description: null,
  location: null,
  allDay: true,
  startTime: '2026-12-19T08:00:00Z',
  endTime: '2026-12-20T07:59:59Z',
  recurringPattern: null,
  recurringEndDate: null,
  createdAt: '2025-08-23T15:40:05Z',
  updatedAt: '2025-08-24T10:00:00Z',
}

function mapped(result: ReturnType<typeof mapEvent>) {
  if (!('event' in result)) throw new Error(`skipped: ${result.skip}`)
  return result.event
}

test('an all-day event in winter is its studio days', () => {
  expect(mapped(mapEvent({ ...event, endTime: '2026-12-20T07:59:00Z' }))).toMatchObject({
    startDay: '2026-12-19', endDay: '2026-12-19', startTime: null, endTime: null,
  })
})

test('an all-day event in summer over three days', () => {
  expect(mapped(mapEvent({ ...event, startTime: '2026-07-04T07:00:00Z', endTime: '2026-07-06T06:59:00Z' }))).toMatchObject({
    startDay: '2026-07-04', endDay: '2026-07-05', startTime: null, endTime: null,
  })
})

test('a timed event is its studio day and wall-clock times', () => {
  expect(mapped(mapEvent({ ...event, allDay: false, startTime: '2026-12-10T17:00:00Z', endTime: '2026-12-10T18:00:00Z' }))).toMatchObject({
    startDay: '2026-12-10', endDay: '2026-12-10', startTime: '09:00', endTime: '10:00',
  })
})

test('a timed event over two days, in daylight time', () => {
  expect(mapped(mapEvent({ ...event, allDay: false, startTime: '2026-10-29T16:00:00Z', endTime: '2026-10-31T17:00:00Z' }))).toMatchObject({
    startDay: '2026-10-29', endDay: '2026-10-31', startTime: '09:00', endTime: '10:00',
  })
})

test('a timed event late in the evening lands on the studio day, not the UTC one', () => {
  expect(mapped(mapEvent({ ...event, allDay: false, startTime: '2026-12-11T05:30:00Z', endTime: '2026-12-11T06:00:00Z' }))).toMatchObject({
    startDay: '2026-12-10', startTime: '21:30', endTime: '22:00',
  })
})

test('an all-day event not stored at the studio midnight is skipped, never guessed', () => {
  expect(mapEvent({ ...event, startTime: '2026-12-19T00:00:00Z' })).toEqual({ skip: 'all-day times not at the studio day bounds' })
  expect(mapEvent({ ...event, endTime: '2026-12-20T08:00:00Z' })).toEqual({ skip: 'all-day times not at the studio day bounds' })
})

test('description becomes notes and location is kept; missing ones are empty', () => {
  expect(mapped(mapEvent({ ...event, description: 'Bring the cards', location: 'Pier 3' }))).toMatchObject({ notes: 'Bring the cards', location: 'Pier 3' })
  expect(mapped(mapEvent(event))).toMatchObject({ notes: '', location: '' })
})

test('created and updated are kept, the old row is named, no project', () => {
  const e = mapped(mapEvent(event))
  expect(e).toMatchObject({ legacyEventId: 'event-1', createdAt: '2025-08-23T15:40:05.000Z', updatedAt: '2025-08-24T10:00:00.000Z' })
  expect(e).not.toHaveProperty('projectId')
})

test('no repeat, or none, carries no repeat and no until', () => {
  expect(mapped(mapEvent(event))).toMatchObject({ repeat: null, repeatUntil: null })
  expect(mapped(mapEvent({ ...event, recurringPattern: 'none', recurringEndDate: '2027-01-01T07:59:59Z' }))).toMatchObject({ repeat: null, repeatUntil: null })
})

test('a known repeat carries with its until day', () => {
  expect(mapped(mapEvent({ ...event, recurringPattern: 'weekly', recurringEndDate: '2027-03-01T07:59:59Z' }))).toMatchObject({ repeat: 'weekly', repeatUntil: '2027-02-28' })
  expect(mapped(mapEvent({ ...event, recurringPattern: 'yearly' }))).toMatchObject({ repeat: 'yearly', repeatUntil: null })
})

test('an unknown repeat is skipped with its reason', () => {
  expect(mapEvent({ ...event, recurringPattern: 'fortnightly' })).toEqual({ skip: 'unknown repeat "fortnightly"' })
})

test('a repeat that ends before it starts is skipped', () => {
  expect(mapEvent({ ...event, recurringPattern: 'daily', recurringEndDate: '2026-12-01T07:59:59Z' })).toEqual({ skip: 'repeats until before it starts' })
})

test('an event that ends before it starts is skipped', () => {
  expect(mapEvent({ ...event, allDay: false, startTime: '2026-12-10T18:00:00Z', endTime: '2026-12-10T17:00:00Z' })).toEqual({ skip: 'ends before it starts' })
})

test('an event with no title is skipped', () => {
  expect(mapEvent({ ...event, title: ' ' })).toEqual({ skip: 'no title' })
})

test('unreadable times are skipped', () => {
  expect(mapEvent({ ...event, startTime: 'never' })).toEqual({ skip: 'unreadable start or end' })
  expect(mapEvent({ ...event, createdAt: '' })).toEqual({ skip: 'unreadable created or updated time' })
  expect(mapEvent({ ...event, recurringPattern: 'daily', recurringEndDate: 'later' })).toEqual({ skip: 'unreadable repeat end' })
})

test('a timed event whose wall clock runs backwards across the fall-back hour is skipped', () => {
  // 01:50 PDT, then 01:10 PST forty minutes later
  expect(mapEvent({ ...event, allDay: false, startTime: '2026-11-01T08:50:00Z', endTime: '2026-11-01T09:10:00Z' })).toEqual({ skip: 'ends before it starts' })
})

test('a title, place or notes past the event form limits is noted', () => {
  expect(pastEventFormLimits({ title: 'x'.repeat(200), location: 'y'.repeat(500), notes: 'z'.repeat(20_000) })).toEqual([])
  expect(pastEventFormLimits({ title: 'x'.repeat(201), location: 'y'.repeat(501), notes: 'z'.repeat(20_001) })).toEqual([
    "title over the form's 200 characters",
    "location over the form's 500 characters",
    "notes over the form's 20000 characters",
  ])
})
