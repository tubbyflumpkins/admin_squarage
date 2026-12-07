/** Checks the kit rule over src/**\/*.tsx: prints `file:line  found` for each violation and exits 1 if there is any. */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findKitRuleViolations, type Violation } from './kitRule'

const root = fileURLToPath(new URL('..', import.meta.url))

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return tsxFiles(path)
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx') ? [path] : []
  })
}

const violations: Violation[] = tsxFiles(join(root, 'src')).flatMap((path) =>
  findKitRuleViolations(readFileSync(path, 'utf8'), relative(root, path).split(sep).join('/')),
)

for (const v of violations) console.log(`${v.file}:${v.line}  ${v.found}`)
process.exit(violations.length > 0 ? 1 : 0)
