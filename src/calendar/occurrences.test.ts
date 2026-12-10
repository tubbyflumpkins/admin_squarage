import { calendarItems, occurrencesBetween, type EventRow } from './occurrences'
import type { TaskRow } from '@/tasks/groups'

function event(changes: Partial<EventRow>): EventRow {
  return {
    id: 'e1',
    title: 'Studio meeting',
    startDay: '2025-06-03',
    endDay: '2025-06-03',
    startTime: null,
    endTime: null,
    location: '',
    notes: '',
    repeat: null,
    repeatUntil: null,
    projectId: null,
    projectName: null,
    orderId: null,
    ...changes,
  }
}

const starts = (list: { startDay: string }[]) => list.map((o) => o.startDay)

test('an event that does not repeat shows once, when it touches the range', () => {
  const e = event({ startDay: '2026-12-08', endDay: '2026-12-10' })
  expect(occurrencesBetween(e, '2026-12-01', '2026-12-31')).toEqual([{ startDay: '2026-12-08', endDay: '2026-12-10' }])
  expect(occurrencesBetween(e, '2026-12-10', '2026-12-31')).toHaveLength(1)
  expect(occurrencesBetween(e, '2026-12-11', '2026-12-31')).toEqual([])
  expect(occurrencesBetween(e, '2026-11-01', '2026-12-07')).toEqual([])
})

test('a weekly event from 2025-06-03 is on every Tuesday of December 2026', () => {
  const e = event({ repeat: 'weekly' })
  expect(starts(occurrencesBetween(e, '2026-12-01', '2026-12-31'))).toEqual(['2026-12-01', '2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29'])
})

test('a repeat stops after its Until day', () => {
  const e = event({ repeat: 'weekly', repeatUntil: '2026-12-10' })
  expect(starts(occurrencesBetween(e, '2026-12-01', '2026-12-31'))).toEqual(['2026-12-01', '2026-12-08'])
})

test('a repeat never starts before the event does', () => {
  const e = event({ startDay: '2026-12-16', endDay: '2026-12-16', repeat: 'weekly' })
  expect(starts(occurrencesBetween(e, '2026-12-01', '2026-12-31'))).toEqual(['2026-12-16', '2026-12-23', '2026-12-30'])
})

test('a two-day event repeated monthly keeps two days', () => {
  const e = event({ startDay: '2026-10-30', endDay: '2026-10-31', repeat: 'monthly' })
  expect(occurrencesBetween(e, '2026-11-01', '2026-12-31')).toEqual([
    { startDay: '2026-11-30', endDay: '2026-12-01' },
    { startDay: '2026-12-30', endDay: '2026-12-31' },
  ])
})

test('a repeat whose days run into the range from before it still shows', () => {
  const e = event({ startDay: '2026-11-30', endDay: '2026-12-02', repeat: 'monthly' })
  expect(occurrencesBetween(e, '2026-12-01', '2026-12-15')).toEqual([{ startDay: '2026-11-30', endDay: '2026-12-02' }])
})

test('a monthly event on the 31st lands on Feb 28 and comes back to the 31st', () => {
  const e = event({ startDay: '2027-01-31', endDay: '2027-01-31', repeat: 'monthly' })
  expect(starts(occurrencesBetween(e, '2027-01-01', '2027-03-31'))).toEqual(['2027-01-31', '2027-02-28', '2027-03-31'])
})

test('a yearly event on Feb 29 falls on Feb 28 in other years', () => {
  const e = event({ startDay: '2028-02-29', endDay: '2028-02-29', repeat: 'yearly' })
  expect(starts(occurrencesBetween(e, '2028-01-01', '2032-12-31'))).toEqual(['2028-02-29', '2029-02-28', '2030-02-28', '2031-02-28', '2032-02-29'])
})

test('a daily event over ten years is cut at 400', () => {
  const e = event({ startDay: '2026-01-01', endDay: '2026-01-01', repeat: 'daily' })
  const list = occurrencesBetween(e, '2026-01-01', '2035-12-31')
  expect(list).toHaveLength(400)
  expect(list[0].startDay).toBe('2026-01-01')
  expect(list[399].startDay).toBe('2027-02-04')
})

test('a daily event begun long ago still lands in a far range', () => {
  const e = event({ startDay: '1990-01-01', endDay: '1990-01-01', repeat: 'daily' })
  expect(starts(occurrencesBetween(e, '2026-12-07', '2026-12-09'))).toEqual(['2026-12-07', '2026-12-08', '2026-12-09'])
})

function task(changes: Partial<TaskRow>): TaskRow {
  return { id: 't1', title: 'Send the proofs', ownerId: null, ownerName: 'Mateo', dueDay: '2026-12-09', notes: '', projectId: null, projectName: null, orderId: null, buildItemId: null, repeat: null, completedAt: null, ...changes }
}

test('calendar items: an event on each day it covers, continues after the first; tasks with a due day in range', () => {
  const items = calendarItems(
    [event({ id: 'fair', title: 'Fair', startDay: '2026-12-08', endDay: '2026-12-10', startTime: '10:00', endTime: '18:00' })],
    [task({}), task({ id: 't2', dueDay: '2027-02-01' }), task({ id: 't3', dueDay: null })],
    '2026-12-09',
    '2026-12-13',
  )
  expect(items).toEqual([
    { kind: 'event', id: 'fair', title: 'Fair', day: '2026-12-09', time: null, continues: true },
    { kind: 'task', id: 't1', title: 'Send the proofs', day: '2026-12-09', ownerName: 'Mateo' },
    { kind: 'event', id: 'fair', title: 'Fair', day: '2026-12-10', time: null, continues: true },
  ])
})

test('a day: all-day events first, then timed ones by start time, then tasks', () => {
  const items = calendarItems(
    [
      event({ id: 'late', title: 'Late', startDay: '2026-12-09', endDay: '2026-12-09', startTime: '16:00', endTime: '17:00' }),
      event({ id: 'early', title: 'Early', startDay: '2026-12-09', endDay: '2026-12-09', startTime: '09:30', endTime: '10:00' }),
      event({ id: 'allday', title: 'Install', startDay: '2026-12-09', endDay: '2026-12-09' }),
    ],
    [task({ title: 'A task' })],
    '2026-12-09',
    '2026-12-09',
  )
  expect(items.map((i) => i.title)).toEqual(['Install', 'Early', 'Late', 'A task'])
  expect(items[1]).toMatchObject({ time: '09:30', continues: false })
})

test('an event repeating more often than it lasts shows once a day', () => {
  const items = calendarItems([event({ startDay: '2026-12-07', endDay: '2026-12-08', repeat: 'daily' })], [], '2026-12-08', '2026-12-08')
  expect(items).toEqual([{ kind: 'event', id: 'e1', title: 'Studio meeting', day: '2026-12-08', time: null, continues: false }])
})

test('the repeats are the events table check', async () => {
  const { EVENT_REPEATS: stored } = await import('@/db/schema')
  const { EVENT_REPEATS } = await import('./occurrences')
  expect([...EVENT_REPEATS]).toEqual([...stored])
})
