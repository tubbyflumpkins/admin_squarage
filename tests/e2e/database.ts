import { neon } from '@neondatabase/serverless'
import { e2eDatabaseLabel } from '../../scripts/e2eDatabase'

/** The database, only if it is the copy E2E_ALLOWED_DB_HOST names (both from .env.local); otherwise this throws. */
export function e2eDatabase() {
  e2eDatabaseLabel(process.env.DATABASE_URL, process.env.E2E_ALLOWED_DB_HOST)
  return neon(process.env.DATABASE_URL!)
}

/**
 * Deletes the tasks whose title starts with `prefix`: one spec's own, so specs running side by side never
 * delete each other's. The prefix must start "E2E " and should name the spec ("E2E tasks: ").
 */
export async function deleteTasksTitled(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteTasksTitled needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from tasks where left(title, length(${prefix})) = ${prefix}`
}

/**
 * Deletes the projects whose name starts with `prefix`: one spec's own. Their tasks and links go with them
 * (the foreign keys cascade). The prefix must start "E2E " and should name the spec ("E2E projects: ").
 */
export async function deleteProjectsNamed(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteProjectsNamed needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from projects where left(name, length(${prefix})) = ${prefix}`
}

/** Deletes the events whose title starts with `prefix`: one spec's own. The prefix must start "E2E " and should name the spec. */
export async function deleteEventsTitled(prefix: string): Promise<void> {
  if (!prefix.startsWith('E2E ') || prefix.length <= 'E2E '.length) throw new Error('deleteEventsTitled needs a spec prefix starting "E2E "')
  await e2eDatabase()`delete from events where left(title, length(${prefix})) = ${prefix}`
}
