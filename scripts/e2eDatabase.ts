/**
 * Which database the browser tests use: their own, never the copy. Pure. Kept here (not under tests/e2e) so
 * vitest runs its test. A database is named only by the first label of its host (`-pooler` dropped); no
 * message ever holds more of an address.
 */
import { RunnerError, hostLabelOf } from './migrations'

export type E2EEnvironment = { E2E_DATABASE_URL?: string; E2E_ALLOWED_DB_HOST?: string; DATABASE_URL?: string }

/**
 * E2E_DATABASE_URL, only when its label equals E2E_ALLOWED_DB_HOST exactly (a label that only starts with it
 * is another database) and differs from DATABASE_URL's, the copy Dylan looks at. Throws a RunnerError otherwise.
 */
export function e2eDatabaseUrl(env: E2EEnvironment): string {
  const label = hostLabelOf(env.E2E_DATABASE_URL)
  if (!label) throw new RunnerError('E2E_DATABASE_URL is missing or cannot be read. Refusing.')
  if (!env.E2E_ALLOWED_DB_HOST) throw new RunnerError('E2E_ALLOWED_DB_HOST is not set. Refusing.')
  if (label !== env.E2E_ALLOWED_DB_HOST) throw new RunnerError(`The tests' database ${label} is not the one E2E_ALLOWED_DB_HOST allows. Refusing.`)
  const copy = hostLabelOf(env.DATABASE_URL)
  if (!copy) throw new RunnerError('DATABASE_URL is missing or cannot be read, so the tests database cannot be told from the copy. Refusing.')
  if (copy === label) throw new RunnerError("The tests' database is the copy. Refusing.")
  return env.E2E_DATABASE_URL!
}
