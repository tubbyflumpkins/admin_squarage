/**
 * `tsx scripts/secretScan.ts` (in `npm run check`): fails when a file git tracks, or one staged for the next
 * commit, holds something that looks like a real Stripe secret: `sk_live_`, `sk_test_`, `rk_live_`, `rk_test_` or
 * `whsec_` at the start of a word, followed by 16 or more letters or digits (what GitHub's secret scanning takes for one). It prints the
 * file and the line, never the value. It reads only what git tracks or has staged (the staged copy, as it would
 * be committed), so a git-ignored file such as `.env.local` is never opened. A test's invented value is built from
 * its prefix and the rest (`'whsec_' + '…'`), once, in `scripts/e2eEnv.ts`.
 *
 * The repo has no git hook mechanism (no husky, simple-git-hooks or prepare script), so nothing runs this before
 * a commit by itself: `npm run check`, which comes before every commit, does.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * A Stripe secret key, restricted key or webhook signing secret, as a scanner sees one: the prefix at the start of
 * a word (a word boundary before it, so `task_test_…` or `disk_live_…` is not one), then 16 or more letters or
 * digits. A publishable key (`pk_`) is public by design and not scanned for.
 */
const SECRET = /\b(?:(?:sk|rk)_(?:test|live)_|whsec_)[A-Za-z0-9]{16,}/

export type SecretFinding = { path: string; line: number }

/** The lines (from 1) of `text` holding something that looks like a Stripe secret. */
export function secretLines(text: string): number[] {
  return text.split('\n').flatMap((line, index) => (SECRET.test(line) ? [index + 1] : []))
}

/** Each file's findings, by `read` (null: nothing to read). A file holding a NUL byte is binary and passed over. */
export function secretScan(paths: readonly string[], read: (path: string) => string | null): SecretFinding[] {
  return paths.flatMap((path) => {
    const text = read(path)
    if (text === null || text.includes('\u0000')) return []
    return secretLines(text).map((line) => ({ path, line }))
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
  for (const { path, line } of findings) console.error(`${path}:${line}  looks like a Stripe secret (the value is not printed)`)
  if (findings.length > 0) {
    console.error(`${findings.length} line(s) look like a Stripe secret. Build an invented one from its prefix and the rest, in scripts/e2eEnv.ts.`)
    process.exit(1)
  }
  console.log('secret scan: no tracked or staged file holds a value that looks like a Stripe secret.')
}
