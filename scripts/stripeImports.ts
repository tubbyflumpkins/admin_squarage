/**
 * Who may use Stripe's packages. The server SDK: `src/payments/stripe.ts` alone, by its default import (`import
 * Stripe from 'stripe'`); every other module takes the Payments interface it exports, so every test stands Stripe
 * in. Stripe's browser packages: `src/payments/PayForm.tsx` alone (the customer's payment form, embedded
 * Checkout), and only `@stripe/stripe-js/pure` (which loads Stripe.js only when asked)
 * and types from `@stripe/stripe-js` (a value import of it loads Stripe.js as soon as the module is). And PayForm
 * itself is imported only by the customer's pay page (and its own test), and re-exported by no file, so Stripe.js
 * never reaches another page.
 * Anything else that imports (a type included), re-exports or requires one of them is a problem. Pure: files in,
 * problems out; `stripeImports.test.ts` walks `src/` and `scripts/`. Parsed with TypeScript's parser, so a
 * comment or a string never counts.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import ts from 'typescript'

const SDK = /^stripe(?:\/.*)?$/
const STRIPE_SCOPE = /^@stripe\//
const isStripe = (specifier: string) => SDK.test(specifier) || STRIPE_SCOPE.test(specifier)

/** The one file allowed the SDK. */
export const STRIPE_FILE = 'src/payments/stripe.ts'
/** The one file allowed Stripe's browser packages. */
export const BROWSER_FILE = 'src/payments/PayForm.tsx'
/** The files that may import BROWSER_FILE: the customer's pay page, and the form's own test. */
export const BROWSER_FILE_USERS = ['src/app/pay/[token]/page.tsx', 'src/payments/PayForm.test.tsx']
/** What BROWSER_FILE may import from Stripe, by value. */
const BROWSER_ENTRIES = ['@stripe/stripe-js/pure']
/** An import of the browser file, by any path. */
const PAY_FORM = /(?:^|\/)PayForm(?:\.tsx?)?$/

export type StripeImportProblem = { path: string; line: number; what: string }

/** What a file does with Stripe's packages (or the payment form) that it may not. `path` is relative to the repo, with forward slashes. */
export function stripeImportProblems(path: string, source: string): StripeImportProblem[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const problems: StripeImportProblem[] = []
  const report = (node: ts.Node, what: string) => problems.push({ path, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, what })

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && PAY_FORM.test(node.moduleSpecifier.text) && path !== BROWSER_FILE && !BROWSER_FILE_USERS.includes(path)) {
      report(node, `imports the payment form (${node.moduleSpecifier.text}) outside the pay page`)
    } else if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && isStripe(node.moduleSpecifier.text)) {
      const entry = node.moduleSpecifier.text
      const clause = node.importClause
      const theDefault = path === STRIPE_FILE && entry === 'stripe' && clause?.name !== undefined && !clause.namedBindings && !clause.isTypeOnly
      const browser = path === BROWSER_FILE && clause !== undefined && (BROWSER_ENTRIES.includes(entry) || (entry === '@stripe/stripe-js' && clause.isTypeOnly))
      if (!theDefault && !browser) report(node, path === STRIPE_FILE && entry === 'stripe' ? 'imports stripe other than by its default' : `imports ${entry}`)
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const target = node.moduleReference.expression
      if (ts.isStringLiteral(target) && isStripe(target.text)) report(node, `imports ${target.text} with import =`)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && isStripe(node.moduleSpecifier.text)) {
      report(node, `re-exports ${node.moduleSpecifier.text}`)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && PAY_FORM.test(node.moduleSpecifier.text)) {
      // Never passed on, by any file: another module would let any page import it
      report(node, `re-exports the payment form (${node.moduleSpecifier.text})`)
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments
      const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const required = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if ((dynamic || required) && first && ts.isStringLiteralLike(first) && isStripe(first.text)) report(node, `${dynamic ? 'imports' : 'requires'} ${first.text} at run time`)
      if ((dynamic || required) && first && ts.isStringLiteralLike(first) && PAY_FORM.test(first.text) && !BROWSER_FILE_USERS.includes(path)) report(node, `imports the payment form (${first.text}) at run time`)
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal) && isStripe(node.argument.literal.text)) {
      report(node, `imports a type from ${node.argument.literal.text}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return problems
}

/** Every source file under `src/` and `scripts/` of a repo, relative to it with forward slashes. */
function sources(root: string): string[] {
  return ['src', 'scripts'].flatMap((folder) =>
    readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:[cm]?[jt]sx?)$/.test(entry.name))
      .map((entry) => relative(root, join(entry.parentPath, entry.name)).split('\\').join('/')),
  )
}

/** Every problem in a repo's `src/` and `scripts/`. */
export function stripeImportProblemsIn(root: string): StripeImportProblem[] {
  return sources(root).flatMap((path) => stripeImportProblems(path, readFileSync(join(root, path), 'utf8')))
}
