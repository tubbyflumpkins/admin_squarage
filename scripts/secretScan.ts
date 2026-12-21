/**
 * `tsx scripts/secretScan.ts` (in `npm run check`): fails when a file git tracks, or one staged for the next
 * commit, holds something that looks like a real secret of a kind this app holds (KINDS, below): a Stripe secret
 * (`sk_live_`, `sk_test_`, `rk_live_`, `rk_test_` or `whsec_` at the start of a word, followed by 16 or more
 * letters or digits, what GitHub's secret scanning takes for one), a Shippo key, a Resend key, the photo store's
 * read-write token, a Shopify token, a Meta access token, or a connection string that holds a password. It prints
 * the file, the line and the kind, never the value. It reads only what git tracks or has staged (the staged copy,
 * as it would be committed), so a git-ignored file such as `.env.local` is never opened. A test's invented value is
 * built from its prefix and the rest (`'whsec_' + '…'`): the run's own, once, in `scripts/e2eEnv.ts`.
 *
 * The repo has no git hook mechanism (no husky, simple-git-hooks or prepare script), so nothing runs this before
 * a commit by itself: `npm run check`, which comes before every commit, does.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Each kind of secret as a scanner sees one: its prefix at the start of a word (a word boundary before it, so
 * `task_test_…`, `disk_live_…` or `pre_…` is not one), then enough letters or digits that an invented short value
 * or a prefix alone is not taken for one. The first kind that matches names the line.
 *
 * - Stripe: a secret key, restricted key or webhook signing secret. A publishable key (`pk_`) is public by design.
 * - Shippo: `shippo_live_` or `shippo_test_` and 16 or more.
 * - Resend: `re_`, then (in today's keys) a short part and `_`, then 20 or more with no `_` among them, which
 *   no ordinary name starting `re_` has.
 * - The photo store (Vercel Blob): `vercel_blob_rw_`, the store's id and the rest.
 * - Shopify: an admin, custom-app or private-app token or a shared secret (`shpat_`, `shpca_`, `shppa_`, `shpss_`).
 * - Meta: an access token, `EAA` and 80 or more (a real one is far longer; a run that long is not chance in a
 *   lock file's hashes).
 * - A connection string with a password: a scheme, `://`, a user, `:`, a password and `@`, the password 8 or more characters and none of
 *   those a placeholder is written with (`<…>`, `${…}`, `…`, `*`), nor `/` or `:` (so an address with a port and a
 *   path is not one). Any scheme: a database's, a cache's, or basic auth in an address.
 */
const KINDS: readonly (readonly [kind: string, pattern: RegExp])[] = [
  ['Stripe secret', /\b(?:(?:sk|rk)_(?:test|live)_|whsec_)[A-Za-z0-9]{16,}/],
  ['Shippo key', /\bshippo_(?:live|test)_[A-Za-z0-9]{16,}/],
  ['Resend key', /\bre_(?:[A-Za-z0-9]{6,12}_)?[A-Za-z0-9]{20,}/],
  ['photo store token', /\bvercel_blob_rw_[A-Za-z0-9_]{16,}/],
  ['Shopify token', /\bshp(?:at|ca|pa|ss)_[A-Za-z0-9]{16,}/],
  ['Meta token', /\bEAA[A-Za-z0-9]{80,}/],
  ['connection string with a password', /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"`<>]+:[^\s:/@'"`<>${}…*]{8,}@/],
]

export type SecretFinding = { path: string; line: number; kind: string }

/** The lines (from 1) of `text` holding something that looks like a secret, each with the first kind it looks like. */
export function secretsIn(text: string): { line: number; kind: string }[] {
  return text.split('\n').flatMap((line, index) => {
    const found = KINDS.find(([, pattern]) => pattern.test(line))
    return found ? [{ line: index + 1, kind: found[0] }] : []
  })
}

/** The lines (from 1) of `text` holding something that looks like a secret. */
export function secretLines(text: string): number[] {
  return secretsIn(text).map((one) => one.line)
}

/** Each file's findings, by `read` (null: nothing to read). A file holding a NUL byte is binary and passed over. */
export function secretScan(paths: readonly string[], read: (path: string) => string | null): SecretFinding[] {
  return paths.flatMap((path) => {
    const text = read(path)
    if (text === null || text.includes('\u0000')) return []
    return secretsIn(text).map(({ line, kind }) => ({ path, line, kind }))
  })
}

const root = fileURLToPath(new URL('..', import.meta.url))

/** git's output of `args`, run in the repo. */
function git(args: string[]): string {
  const run = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  if (run.status !== 0) throw new Error(`git ${args[0]} failed.`)
  return run.stdout
}
const listed = (output: string) => output.split('\u0000').filter(Boolean)

/** The working copy of a tracked file (null when it is gone or not a file). */
function readTracked(path: string): string | null {
  const full = join(root, path)
  if (!existsSync(full) || !statSync(full).isFile()) return null
  return readFileSync(full, 'utf8')
}

/** The staged copy of a file, as the next commit would hold it (null when git has none). */
function readStaged(path: string): string | null {
  const run = spawnSync('git', ['show', `:${path}`], { cwd: root, encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 })
  return run.status === 0 ? run.stdout.toString('utf8') : null
}

/** This repo's findings: every tracked file's working copy, then every staged file's staged copy. */
export function repoFindings(): SecretFinding[] {
  const tracked = secretScan(listed(git(['ls-files', '-z'])), readTracked)
  const staged = secretScan(listed(git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])), readStaged)
  const seen = new Set<string>()
  return [...tracked, ...staged].filter((one) => {
    const key = `${one.path}:${one.line}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const findings = repoFindings()
  for (const { path, line, kind } of findings) console.error(`${path}:${line}  looks like a ${kind} (the value is not printed)`)
  if (findings.length > 0) {
    console.error(`${findings.length} line(s) look like a secret. Build an invented one from its prefix and the rest (the run's own, in scripts/e2eEnv.ts).`)
    process.exit(1)
  }
  console.log('secret scan: no tracked or staged file holds a value that looks like a secret (Stripe, Shippo, Resend, the photo store, Shopify, Meta, a connection string with a password).')
}
