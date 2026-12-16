import 'server-only'
import { desc, eq, isNull, or } from 'drizzle-orm'
import { db } from '@/db'
import { notes } from '@/db/schema'

export type Note = { id: string; title: string; content: string }

/**
 * The notes one person may see: their own, and old ones with no owner. Newest edit first. `userId` is the
 * session's user, read on the server; never pass an id from the client. Throws with no database.
 */
export async function listNotes(userId: string): Promise<Note[]> {
  if (!db) throw new Error('No database: the notes cannot be read.')
  return db
    .select({ id: notes.id, title: notes.title, content: notes.content })
    .from(notes)
    .where(or(eq(notes.userId, userId), isNull(notes.userId)))
    .orderBy(desc(notes.updatedAt), desc(notes.id))
}
