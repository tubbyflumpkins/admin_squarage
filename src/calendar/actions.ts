'use server'

import { eq, sql } from 'drizzle-orm'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { events, projects } from '@/db/schema'
import { compareDays, isDay } from '@/kit/days'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { EVENT_LOCATION_MAX, EVENT_NOTES_MAX, EVENT_TITLE_MAX } from './limits'
import { EVENT_REPEATS } from './occurrences'

const id = z.string().min(1).max(255)
const day = z.string().refine(isDay, 'Pick a day.')
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const END_BEFORE_START = 'The end is before the start.'

const eventSchema = z
  .object({
    id: id.optional(),
    title: z.string().trim().min(1, 'Write a title.').max(EVENT_TITLE_MAX, `Keep the title under ${EVENT_TITLE_MAX} characters.`),
    startDay: day,
    endDay: day,
    allDay: z.boolean(),
    // read only when the event is timed, so an all-day event's leftover times never refuse it
    startTime: z.string().max(20).nullable(),
    endTime: z.string().max(20).nullable(),
    location: z.string().trim().max(EVENT_LOCATION_MAX, `Keep the place under ${EVENT_LOCATION_MAX} characters.`),
    notes: z.string().max(EVENT_NOTES_MAX, `Keep the notes under ${EVENT_NOTES_MAX.toLocaleString('en-US')} characters.`),
    repeat: z.enum(EVENT_REPEATS).nullable(),
    repeatUntil: day.nullable(),
    projectId: id.nullable(),
  })
  .superRefine((e, ctx) => {
    const refuse = (path: string, message: string) => ctx.addIssue({ code: 'custom', path: [path], message })
    if (compareDays(e.endDay, e.startDay) < 0) refuse('endDay', END_BEFORE_START)
    if (!e.allDay) {
      if (e.startTime === null) refuse('startTime', 'Pick a start time.')
      else if (!TIME.test(e.startTime)) refuse('startTime', 'Use a time like 14:30.')
      if (e.endTime === null) refuse('endTime', 'Pick an end time.')
      else if (!TIME.test(e.endTime)) refuse('endTime', 'Use a time like 14:30.')
      else if (e.startTime !== null && TIME.test(e.startTime) && e.startDay === e.endDay && e.endTime < e.startTime) refuse('endTime', END_BEFORE_START)
    }
    if (e.repeat !== null && e.repeatUntil !== null && compareDays(e.repeatUntil, e.startDay) < 0) refuse('repeatUntil', 'Until is before the start.')
  })
const byId = z.object({ id })

const GONE = 'That event is gone.'

function database() {
  if (!db) throw new Error('No database: the event cannot be saved.')
  return db
}

/** The calendar, Home, the project lists, and the pages of the projects the event was and is on. */
function revalidateEventPages(...projectIds: (string | null | undefined)[]) {
  for (const path of ['/calendar', '/', '/projects', '/projects/done']) revalidatePath(path)
  for (const projectId of new Set(projectIds)) if (projectId) revalidatePath(`/projects/${projectId}`)
}

/** A new event, or an event's whole series changed (a repeat has no single-occurrence changes). */
export async function saveEvent(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('calendar')
    const data = eventSchema.parse(input)
    const store = database()
    if (data.projectId !== null) {
      const [project] = await store.select({ id: projects.id }).from(projects).where(eq(projects.id, data.projectId)).limit(1)
      if (!project) return fail('Check the marked fields.', { projectId: 'That project is gone.' })
    }
    const values = {
      title: data.title,
      startDay: data.startDay,
      endDay: data.endDay,
      startTime: data.allDay ? null : data.startTime,
      endTime: data.allDay ? null : data.endTime,
      location: data.location,
      notes: data.notes,
      repeat: data.repeat,
      repeatUntil: data.repeat === null ? null : data.repeatUntil,
      projectId: data.projectId,
    }
    if (data.id === undefined) {
      const newId = crypto.randomUUID()
      await store.insert(events).values({ id: newId, ...values })
      revalidateEventPages(data.projectId)
      return ok({ id: newId })
    }
    const [stored] = await store.select({ projectId: events.projectId }).from(events).where(eq(events.id, data.id)).limit(1)
    if (!stored) return fail(GONE)
    const [saved] = await store
      .update(events)
      .set({ ...values, updatedAt: sql`now()` })
      .where(eq(events.id, data.id))
      .returning({ id: events.id })
    if (!saved) return fail(GONE)
    revalidateEventPages(stored.projectId, data.projectId)
    return ok({ id: data.id })
  } catch (error) {
    return failureOf(error)
  }
}

/** Deletes an event, every repeat of it. One already gone is fine: the person wanted it gone, and it is. */
export async function deleteEvent(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('calendar')
    const data = byId.parse(input)
    const [deleted] = await database().delete(events).where(eq(events.id, data.id)).returning({ projectId: events.projectId })
    revalidateEventPages(deleted?.projectId)
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
