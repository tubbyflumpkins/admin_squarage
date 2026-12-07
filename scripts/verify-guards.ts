/**
 * Checks that every server action and API route under src/ calls requireSectionForAction. Prints
 * `file  missing requireSectionForAction` for each that does not and exits 1; a file opted out with
 * `// public: <reason>` on its first line is printed as a notice.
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
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : []
  })
}

const files: SourceFile[] = sourceFiles(join(root, 'src')).map((path) => ({
  path: relative(root, path).split(sep).join('/'),
  source: readFileSync(path, 'utf8'),
}))

const { missing, publicFiles } = checkGuards(files)
for (const { path, reason } of publicFiles) console.log(`notice: ${path}  public: ${reason}`)
for (const path of missing) console.log(`${path}  missing requireSectionForAction`)
process.exit(missing.length > 0 ? 1 : 0)
