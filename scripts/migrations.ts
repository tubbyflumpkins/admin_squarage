/**
 * The pure core of scripts/migrate.ts. A migration is a hand-written SQL file in migrations/ named
 * NNNN_words.sql (four digits, then lower-case words joined by underscores), applied once, in name order.
 */
const MIGRATION_NAME = /^\d{4}_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/

/** The files not yet applied, in name order. Throws on any file whose name is not NNNN_words.sql. */
export function pendingMigrations(files: string[], applied: string[]): string[] {
  const bad = files.filter((file) => !MIGRATION_NAME.test(file))
  if (bad.length > 0) throw new Error(`Not a migration name (NNNN_words.sql): ${bad.join(', ')}`)
  const done = new Set(applied)
  return files.filter((file) => !done.has(file)).sort()
}

/**
 * The first label of DATABASE_URL's host, `-pooler` dropped: the one part of the address a script prints,
 * so whoever runs it sees which database it is about to touch. Throws without echoing the address.
 */
export function databaseLabel(databaseUrl: string | undefined): string {
  let host = ''
  try {
    host = new URL(databaseUrl ?? '').hostname
  } catch {
    // reported below, without the address
  }
  if (!host) throw new Error('DATABASE_URL is missing or cannot be read.')
  return host.split('.')[0].replace(/-pooler$/, '')
}
