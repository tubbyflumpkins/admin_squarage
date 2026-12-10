/**
 * The pure core of scripts/migrate.ts. A migration is a hand-written SQL file in migrations/ named
 * NNNN_words.sql (four digits, then lower-case words joined by underscores), applied once, in name order.
 */
import { createHash } from 'node:crypto'

const MIGRATION_NAME = /^\d{4}_[a-z0-9]+(?:_[a-z0-9]+)*\.sql$/

/** An error of the scripts' own, whose message names nothing of the connection: safe to print as it is. */
export class RunnerError extends Error {}

/**
 * The files not yet applied, in name order. Throws on any file whose name is not NNNN_words.sql, and on two
 * files that share a number (their order would rest on the words).
 */
export function pendingMigrations(files: string[], applied: string[]): string[] {
  const bad = files.filter((file) => !MIGRATION_NAME.test(file))
  if (bad.length > 0) throw new RunnerError(`Not a migration name (NNNN_words.sql): ${bad.join(', ')}`)
  const sorted = [...files].sort()
  const shared = sorted.filter((file, i) => sorted.some((other, j) => j !== i && other.slice(0, 4) === file.slice(0, 4)))
  if (shared.length > 0) throw new RunnerError(`Two migrations share a number: ${shared.join(', ')}`)
  const done = new Set(applied)
  return sorted.filter((file) => !done.has(file))
}

/** A migration file's checksum, as admin_migrations stores it: the sha256 of its text, in hex. */
export function checksumOf(sql: string): string {
  return createHash('sha256').update(sql, 'utf8').digest('hex')
}

/**
 * The applied files whose text on disk no longer matches the checksum stored when they were applied, in name
 * order. A file applied before checksums were kept (null) is no change; nor is a file not yet applied.
 */
export function changedMigrations(files: { name: string; checksum: string }[], applied: { name: string; checksum: string | null }[]): string[] {
  const stored = new Map(applied.map((row) => [row.name, row.checksum]))
  return files
    .filter((file) => {
      const checksum = stored.get(file.name)
      return checksum != null && checksum !== file.checksum
    })
    .map((file) => file.name)
    .sort()
}

/** The first label of a connection address's host, `-pooler` dropped; null if it has none or cannot be read. */
export function hostLabelOf(databaseUrl: string | undefined): string | null {
  let host = ''
  try {
    host = new URL(databaseUrl ?? '').hostname
  } catch {
    // reported by the caller, without the address
  }
  return host ? host.split('.')[0].replace(/-pooler$/, '') : null
}

/**
 * The first label of the host of DATABASE_URL (or of the variable named), `-pooler` dropped: the one part of
 * the address a script prints, so whoever runs it sees which database it is about to touch. Throws without
 * echoing the address.
 */
export function databaseLabel(databaseUrl: string | undefined, variable = 'DATABASE_URL'): string {
  const label = hostLabelOf(databaseUrl)
  if (!label) throw new RunnerError(`${variable} is missing or cannot be read.`)
  return label
}

/**
 * A write must name the database it means: with `--apply`, `--host <label>` must equal the database's first
 * host label exactly (not a prefix, not another case). Throws a RunnerError otherwise; a dry run needs nothing.
 * Every writing script calls it before it connects or reads anything.
 */
export function requireHostForApply(args: readonly string[], label: string): void {
  if (!args.includes('--apply')) return
  const at = args.indexOf('--host')
  const host = at >= 0 ? args[at + 1] : undefined
  if (host === undefined || host.startsWith('--')) throw new RunnerError(`--apply needs --host <label>: the database label above (${label}).`)
  if (host !== label) throw new RunnerError(`--host ${host} is not this database (${label}). Nothing written.`)
}

/** A plain error code (ENOTFOUND, 28P01), on the error or on its cause; anything else is not one. */
function codeOf(error: unknown): string | null {
  for (let at = error, depth = 0; at && typeof at === 'object' && depth < 3; at = (at as { cause?: unknown }).cause, depth++) {
    const code = (at as { code?: unknown }).code
    if (typeof code === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(code)) return code
  }
  return null
}

/**
 * What a script prints for an error that is not a migration's own SQL failing. A driver or connection error
 * can carry the full host or the role name in its message, so only the fixed line and the error's code are
 * printed; a RunnerError's message is the scripts' own and prints as it is.
 */
export function safeErrorLine(error: unknown, fixed: string): string {
  if (error instanceof RunnerError) return error.message
  const code = codeOf(error)
  return code ? `${fixed} (${code})` : fixed
}
