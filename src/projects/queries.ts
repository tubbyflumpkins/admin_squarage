import 'server-only'
import { asc, isNull } from 'drizzle-orm'
import { db } from '@/db'
import { projects } from '@/db/schema'

/** Open projects (no `done_at`), by name: what a project picker offers. Throws with no database. */
export async function listProjectNames(): Promise<{ id: string; name: string }[]> {
  if (!db) throw new Error('No database: the projects cannot be read.')
  return db.select({ id: projects.id, name: projects.name }).from(projects).where(isNull(projects.doneAt)).orderBy(asc(projects.name))
}
