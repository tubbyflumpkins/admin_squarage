/**
 * Checks that every server action and route handler under src/ starts with await requireSectionForAction.
 * Reads every script file (.ts, .tsx, .js, .jsx and their .mjs/.cjs/.mts/.cts kin; tests and .d.ts skipped),
 * prints `file:line  what` for each problem and exits 1; a file opted out with `// public: <reason>` on its
 * first line is printed as a notice.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkGuards, type SourceFile } from './guards'

const root = fileURLToPath(new URL('..', import.meta.url))

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\.[cm]?[jt]sx?$/.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name) ? [path] : []
  })
}

const files: SourceFile[] = sourceFiles(join(root, 'src')).map((path) => ({
  path: relative(root, path).split(sep).join('/'),
  source: readFileSync(path, 'utf8'),
}))

const { problems, publicFiles } = checkGuards(files)
for (const { path, reason } of publicFiles) console.log(`notice: ${path}  public: ${reason}`)
for (const { path, line, what } of problems) console.log(`${path}:${line}  ${what}`)
process.exit(problems.length > 0 ? 1 : 0)
