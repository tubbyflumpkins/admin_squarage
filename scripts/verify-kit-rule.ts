/**
 * Checks the kit rule over src/: every .ts and .tsx file (tests skipped) for classes, raw elements, inline
 * style and class constants, and every .css file but globals.css. Prints `file:line  found` for each
 * violation and exits 1 if there is any.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { findKitRuleViolations, isForbiddenCssFile, type Violation } from './kitRule'

const root = fileURLToPath(new URL('..', import.meta.url))

function allFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? allFiles(path) : [path]
  })
}

const files = allFiles(join(root, 'src')).map((path) => relative(root, path).split(sep).join('/'))
const isSource = (file: string) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && !file.endsWith('.d.ts')

const violations: Violation[] = [
  ...files.filter(isForbiddenCssFile).map((file): Violation => ({ file, line: 1, found: 'a stylesheet of its own', why: 'css' })),
  ...files.filter(isSource).flatMap((file) => findKitRuleViolations(readFileSync(join(root, file), 'utf8'), file)),
]

for (const v of violations) console.log(`${v.file}:${v.line}  ${v.found}`)
process.exit(violations.length > 0 ? 1 : 0)
