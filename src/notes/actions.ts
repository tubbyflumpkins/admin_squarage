'use server'

import { and, eq, isNull, or } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { notes } from '@/db/schema'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'

// The notes table is the old admin's, still live on it: rows are written the way it writes them (the
// writer's user id, timestamps without a zone set from here), so it keeps reading them.
//
// A note is its writer's. Old notes with no owner are everyone's, and saving one does not take it over. The
// owner is always the session's user and every write is checked against the row in the database, never the form.

const id = z.string().min(1).max(255)
const title = z.string().trim().min(1, 'Write a title.').max(200, 'Keep the title under 200 characters.')
const content = z.string().max(100_000, 'Keep the note under 100,000 characters.')

const addSchema = z.object({ title })
const saveSchema = z.object({ id, title, content })
const byId = z.object({ id })

const GONE = 'That note is gone.'

function database() {
  if (!db) throw new Error('No database: the note cannot be saved.')
  return db
}

/** The rows this person may change: their own, and those with no owner. */
function changeableBy(userId: string) {
  return or(eq(notes.userId, userId), isNull(notes.userId))
}

/** The note's owner as stored: undefined when there is no such note, null when it has no owner. */
async function ownerOf(noteId: string): Promise<string | null | undefined> {
  const [row] = await database().select({ userId: notes.userId }).from(notes).where(eq(notes.id, noteId)).limit(1)
  return row ? row.userId : undefined
}

/** A new, empty note with a title, owned by whoever is signed in. */
export async function addNote(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const user = await requireSectionForAction('home')
    const data = addSchema.parse(input)
    const newId = crypto.randomUUID()
    const now = new Date()
    await database().insert(notes).values({ id: newId, userId: user.id, title: data.title, content: '', createdAt: now, updatedAt: now })
    revalidateOffice()
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

/** A note's title and body, saved whole. Another person's note is "gone": it is not theirs to see. */
export async function saveNote(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('home')
    const data = saveSchema.parse(input)
    const owner = await ownerOf(data.id)
    if (owner === undefined || (owner !== null && owner !== user.id)) return fail(GONE)
    // The same check in the write, so a note that changed hands since the read is not written over
    const [saved] = await database()
      .update(notes)
      .set({ title: data.title, content: data.content, updatedAt: new Date() })
      .where(and(eq(notes.id, data.id), changeableBy(user.id)))
      .returning({ id: notes.id })
    if (!saved) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Deletes a note of one's own, or one with no owner. One already gone is ok: the person wanted it gone, and it
 * is. Another person's note is answered the same way, and nothing is deleted, so no one can tell it is there.
 */
export async function deleteNote(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('home')
    const { id: noteId } = byId.parse(input)
    const owner = await ownerOf(noteId)
    if (owner === undefined || (owner !== null && owner !== user.id)) return ok()
    await database().delete(notes).where(and(eq(notes.id, noteId), changeableBy(user.id)))
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
