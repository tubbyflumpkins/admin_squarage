/**
 * The guard check: every server action and every API route calls requireSectionForAction, the one place roles
 * are enforced for them. Pure: files in, findings out. scripts/verify-guards.ts walks src/.
 */

export interface SourceFile {
  /** Relative to the repo, with forward slashes: 'src/orders/actions.ts'. */
  path: string
  source: string
}

/** A 'use server' directive: the line holds nothing else (a file's first statement, or a function's). */
const USE_SERVER = /^\s*(['"])use server\1;?\s*$/m

/** The next-auth handler answers sign-in itself. */
const AUTH_ROUTES = 'src/app/api/auth/'

/** The exact opt-out, on the first line: `// public: <reason>`. */
const PUBLIC = /^\/\/ public: (\S.*)$/

const GUARD = 'requireSectionForAction('

export function needsGuard({ path, source }: SourceFile): boolean {
  const isRoute = path.startsWith('src/app/api/') && /\/route\.(ts|tsx|js)$/.test(path) && !path.startsWith(AUTH_ROUTES)
  return isRoute || USE_SERVER.test(source)
}

export function checkGuards(files: readonly SourceFile[]): { missing: string[]; publicFiles: { path: string; reason: string }[] } {
  const missing: string[] = []
  const publicFiles: { path: string; reason: string }[] = []
  for (const file of files) {
    if (!needsGuard(file)) continue
    const optOut = PUBLIC.exec(file.source.split('\n', 1)[0].trimEnd())
    if (optOut) publicFiles.push({ path: file.path, reason: optOut[1] })
    else if (!file.source.includes(GUARD)) missing.push(file.path)
  }
  return { missing, publicFiles }
}
