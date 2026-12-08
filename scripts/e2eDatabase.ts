/**
 * Which database the e2e run may write to. Pure. The first label of DATABASE_URL's host (before the first
 * dot, `-pooler` dropped) must equal E2E_ALLOWED_DB_HOST exactly (a label that only starts with it is another
 * database, such as a branch named after the copy); otherwise it throws, naming the
 * label it saw and never the address. Kept here (not under tests/e2e) so vitest runs its test.
 */
export function e2eDatabaseLabel(databaseUrl: string | undefined, allowed: string | undefined): string {
  let host: string
  try {
    host = new URL(databaseUrl ?? '').hostname
  } catch {
    throw new Error('E2E: DATABASE_URL is missing or cannot be read, so nothing was written.')
  }
  if (!host) throw new Error('E2E: DATABASE_URL has no host, so nothing was written.')
  const label = host.split('.')[0].replace(/-pooler$/, '')
  if (!allowed) throw new Error(`E2E: E2E_ALLOWED_DB_HOST is not set, so nothing was written to the database ${label}.`)
  if (label !== allowed) throw new Error(`E2E: the database ${label} is not the one E2E_ALLOWED_DB_HOST allows, so nothing was written.`)
  return label
}
