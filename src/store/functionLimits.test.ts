import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { STRIPE_RETRIES, STRIPE_TIMEOUT_MS } from '@/payments/stripe'

// Every page and route that can reach Stripe, Shippo or Resend names its own function limit (maxDuration, seconds).
// A server action takes the limit of the page segment it is called from (Next 15.5's route segment config), so a
// page counts when any file it imports, however deep, imports one of the outside callers. Found by reading every
// import: `from '…'`, `import('…')`, a side-effect `import '…'`, `require('…')`, single or double quotes, with only
// type-only statements left out. A new page that reaches out and is not in the table fails here until its limit is
// set and argued in its file. A layout, template or default file runs under whatever page is open, so none of them
// may reach out at all (an action there would take each page's limit, unseen).
const src = join(__dirname, '..')
const app = join(src, 'app')
const OUTSIDE = ['payments/stripe.ts', 'shipping/shippo.ts', 'mail/send.ts', 'email-capture/discount.ts'].map((f) => join(src, f))

const LIMITS: Record<string, number> = {
  'api/stripe/webhook/route.ts': 60,
  'api/store/checkout/route.ts': 60,
  'api/store/checkout/[checkoutId]/shipping/route.ts': 60,
  'api/store/checkout/order/shipping/route.ts': 60,
  'api/store/order/[[...token]]/route.ts': 30,
  'api/email-capture/public/subscribe/route.ts': 30,
  'pay/[token]/checkout/route.ts': 60,
  'pay/[token]/page.tsx': 30,
  '(office)/orders/[id]/page.tsx': 60,
  '(office)/orders/page.tsx': 60,
  '(office)/orders/numbers/page.tsx': 30,
  '(office)/orders/schedule/page.tsx': 30,
  '(office)/emails/page.tsx': 30,
  '(office)/emails/subscribers.csv/route.ts': 30,
  '(office)/settings/page.tsx': 30,
  '(office)/account/page.tsx': 30,
}

const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]))

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('@/') ? join(src, spec.slice(2)) : spec.startsWith('.') ? resolve(dirname(from), spec) : null
  if (base === null) return null
  for (const ext of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) if (existsSync(base + ext) && statSync(base + ext).isFile()) return base + ext
  return null
}

/**
 * A whole type-only statement, which brings no code: `type` then braces, `* as X`, `*` or one default name, then
 * `from`. Never a type declaration (`export type X = …`): what follows one is still read. A default name needs a
 * space after `type`: `import typeGuards from …` is a default import of code whose name starts with those letters.
 */
const TYPE_ONLY = /^\s*(?:import|export)\s+type(?:\s*\{[^}]*\}|\s*\*(?:\s+as\s+\w+)?|\s+\w+)\s*from\s+(['"])[^'"]+\1;?/gm
/** Every way a file names another: `from`, `import(…)`, a bare `import`, `require(…)`. */
const SPECIFIER = /(?:\bfrom\s+|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])([^'"]+)\1/g

const imports = new Map<string, string[]>()
function importsOf(file: string): string[] {
  if (!imports.has(file)) {
    const text = readFileSync(file, 'utf8')
    const code = text.replace(TYPE_ONLY, '')
    const specs = [...code.matchAll(SPECIFIER)].map((m) => m[2])
    imports.set(file, specs.map((s) => resolveImport(file, s)).filter((f): f is string => f !== null))
  }
  return imports.get(file)!
}

function reachesOutside(entry: string): boolean {
  const seen = new Set([entry])
  const queue = [entry]
  while (queue.length > 0) {
    for (const next of importsOf(queue.pop()!)) {
      if (OUTSIDE.includes(next)) return true
      if (!seen.has(next)) {
        seen.add(next)
        queue.push(next)
      }
    }
  }
  return false
}

const limitOf = (file: string) => {
  const found = /^export const maxDuration = (\d+)$/m.exec(readFileSync(file, 'utf8'))
  return found ? Number(found[1]) : null
}

const files = walk(app)
const entries = files.filter((f) => /\/(page|route)\.tsx?$/.test(f))
const shells = files.filter((f) => /\/(layout|template|default)\.tsx?$/.test(f))
const reaching = entries.filter(reachesOutside).map((f) => relative(app, f)).sort()
const oneStripeCall = (STRIPE_TIMEOUT_MS / 1000) * (1 + STRIPE_RETRIES)

test('the scan finds the outside callers through deep imports', () => {
  expect(OUTSIDE.every((f) => existsSync(f))).toBe(true)
  expect(reaching).toContain('(office)/orders/[id]/page.tsx')
  expect(reaching).toContain('api/stripe/webhook/route.ts')
})

test('the scan reads every way of importing, and skips type-only statements', () => {
  const sample = [
    "import type { A } from './typeOnly'",
    "export type { B } from \"./typeOnlyToo\"",
    "import { c } from './named'",
    'import "./sideEffect"',
    "const lazy = await import('./lazy')",
    "const old = require(\"./required\")",
    "export { d } from './reexport'",
    // A type declaration is not a type-only import: what follows it is still read
    'export type X = { a: string }',
    "export { y } from './afterTypeDeclaration'",
    "import type * as T from './typeNamespace'",
    "import type Default from './typeDefault'",
    "import type{ E } from './typeNoSpaceBraces'",
    // A default import whose NAME starts with `type` brings code: `type` is the keyword only with a space (or a brace or star) after it
    "import typeGuards from './nameStartsWithType'",
    "export typeof from './alsoCode'",
  ].join('\n')
  const found = [...sample.replace(TYPE_ONLY, '').matchAll(SPECIFIER)].map((m) => m[2])
  expect(found).toEqual(['./named', './sideEffect', './lazy', './required', './reexport', './afterTypeDeclaration', './nameStartsWithType', './alsoCode'])
})

test('no layout, template or default file reaches Stripe, Shippo or Resend', () => {
  expect(shells.length).toBeGreaterThan(0)
  expect(shells.filter(reachesOutside).map((f) => relative(app, f))).toEqual([])
})

test('every page and route that reaches Stripe, Shippo or Resend is in the table, and only those', () => {
  expect(reaching).toEqual(Object.keys(LIMITS).sort())
})

test.each(Object.entries(LIMITS))('%s may run %i seconds: past one Stripe call with its retry, within what a project not on Fluid may set', (entry, seconds) => {
  expect(limitOf(join(app, entry))).toBe(seconds)
  expect(seconds).toBeGreaterThan(oneStripeCall)
  expect(seconds).toBeLessThanOrEqual(60)
})
