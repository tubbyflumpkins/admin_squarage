/**
 * One old calendar event (the old admin's `calendar_events` row) as a new event, or the reason it is not carried.
 * Pure. The old admin stored instants: a browser in Los Angeles turned the typed day and time into a Date, and
 * drizzle wrote it to a zoneless timestamp as UTC wall clock. An all-day event was stored from the studio's
 * midnight of its first day to 23:59:59 of its last (the end is inclusive). The new table holds studio wall-clock
 * days and times, so each instant is read back in the studio's zone.
 */
import { compareDays, STUDIO_TIME_ZONE } from '@/kit/days'
import { EVENT_LOCATION_MAX, EVENT_NOTES_MAX, EVENT_TITLE_MAX } from '@/calendar/limits'
import { EVENT_REPEATS, type EventRepeat } from '@/calendar/occurrences'

/** An old `calendar_events` row, as the carry-over reads it. Times: ISO, UTC. */
export type OldEvent = {
  id: string
  title: string
  description: string | null
  location: string | null
  allDay: boolean
  startTime: string
  endTime: string
  recurringPattern: string | null
  recurringEndDate: string | null
  createdAt: string
  updatedAt: string
}

/** The new event. No project (the old admin had none). Both times null is all day. Instants are ISO strings. */
export type NewEvent = {
  title: string
  startDay: string
  endDay: string
  startTime: string | null
  endTime: string | null
  location: string
  notes: string
  repeat: EventRepeat | null
  repeatUntil: string | null
  legacyEventId: string
  createdAt: string
  updatedAt: string
}

export type EventOutcome = { skip: string } | { event: NewEvent }

const studioClock = new Intl.DateTimeFormat('en-US', {
  timeZone: STUDIO_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** The studio day and `HH:MM` an instant falls on. */
function studioWallClock(at: Date): { day: string; time: string } {
  const p = Object.fromEntries(studioClock.formatToParts(at).map((x) => [x.type, x.value]))
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` }
}

function readInstant(value: string | null): Date | null {
  if (!value) return null
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? null : at
}

function isRepeat(value: string): value is EventRepeat {
  return (EVENT_REPEATS as readonly string[]).includes(value)
}

export function mapEvent(event: OldEvent): EventOutcome {
  const title = event.title.trim()
  if (title === '') return { skip: 'no title' }
  const start = readInstant(event.startTime)
  const end = readInstant(event.endTime)
  if (!start || !end) return { skip: 'unreadable start or end' }
  const created = readInstant(event.createdAt)
  const updated = readInstant(event.updatedAt)
  if (!created || !updated) return { skip: 'unreadable created or updated time' }
  if (end.getTime() < start.getTime()) return { skip: 'ends before it starts' }

  const from = studioWallClock(start)
  const to = studioWallClock(end)
  let startTime: string | null = null
  let endTime: string | null = null
  if (event.allDay) {
    // Stored as the studio's 00:00 of the first day to 23:59 of the last; anything else is not read as days
    if (from.time !== '00:00' || to.time !== '23:59') return { skip: 'all-day times not at the studio day bounds' }
  } else {
    startTime = from.time
    endTime = to.time
  }
  // The wall clock can run backwards across the fall-back hour; the new table and the app refuse that
  const order = compareDays(from.day, to.day)
  if (order > 0 || (order === 0 && startTime !== null && endTime! < startTime)) return { skip: 'ends before it starts' }

  const pattern = (event.recurringPattern ?? '').trim()
  let repeat: EventRepeat | null = null
  let repeatUntil: string | null = null
  if (pattern !== '' && pattern !== 'none') {
    if (!isRepeat(pattern)) return { skip: `unknown repeat "${pattern.slice(0, 20)}"` }
    repeat = pattern
    if (event.recurringEndDate !== null) {
      const until = readInstant(event.recurringEndDate)
      if (!until) return { skip: 'unreadable repeat end' }
      repeatUntil = studioWallClock(until).day
      if (compareDays(repeatUntil, from.day) < 0) return { skip: 'repeats until before it starts' }
    }
  }

  return {
    event: {
      title,
      startDay: from.day,
      endDay: to.day,
      startTime,
      endTime,
      location: (event.location ?? '').trim(),
      notes: (event.description ?? '').trimEnd(),
      repeat,
      repeatUntil,
      legacyEventId: event.id,
      createdAt: created.toISOString(),
      updatedAt: updated.toISOString(),
    },
  }
}

/**
 * What the event form would refuse in a carried event, so it could not be saved unchanged in the app: a title,
 * place or notes past the form's limits (`src/calendar/limits.ts`). The row still carries; the dry run notes it.
 */
export function pastEventFormLimits(event: Pick<NewEvent, 'title' | 'location' | 'notes'>): string[] {
  const notes: string[] = []
  if (event.title.length > EVENT_TITLE_MAX) notes.push(`title over the form's ${EVENT_TITLE_MAX} characters`)
  if (event.location.length > EVENT_LOCATION_MAX) notes.push(`location over the form's ${EVENT_LOCATION_MAX} characters`)
  if (event.notes.length > EVENT_NOTES_MAX) notes.push(`notes over the form's ${EVENT_NOTES_MAX} characters`)
  return notes
}
