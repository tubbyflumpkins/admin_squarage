/**
 * Who may use Stripe's SDK: `src/payments/stripe.ts` alone, by its default import (`import Stripe from 'stripe'`).
 * Every other module takes the Payments interface it exports, so every test stands Stripe in. Any other file that
 * imports (a type included), re-exports or requires `stripe` by any of its entries is a problem, and so is
 * anything from `@stripe/*` anywhere (Stripe.js and the rest: card data never touches admin). Pure: files in,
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

export type StripeImportProblem = { path: string; line: number; what: string }

/** What a file does with Stripe's packages that it may not. `path` is relative to the repo, with forward slashes. */
export function stripeImportProblems(path: string, source: string): StripeImportProblem[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const problems: StripeImportProblem[] = []
  const report = (node: ts.Node, what: string) => problems.push({ path, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, what })

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && isStripe(node.moduleSpecifier.text)) {
      const entry = node.moduleSpecifier.text
      const clause = node.importClause
      const theDefault = path === STRIPE_FILE && entry === 'stripe' && clause?.name !== undefined && !clause.namedBindings && !clause.isTypeOnly
      if (!theDefault) report(node, path === STRIPE_FILE && entry === 'stripe' ? 'imports stripe other than by its default' : `imports ${entry}`)
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const target = node.moduleReference.expression
      if (ts.isStringLiteral(target) && isStripe(target.text)) report(node, `imports ${target.text} with import =`)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && isStripe(node.moduleSpecifier.text)) {
      report(node, `re-exports ${node.moduleSpecifier.text}`)
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments
      const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const required = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if ((dynamic || required) && first && ts.isStringLiteralLike(first) && isStripe(first.text)) report(node, `${dynamic ? 'imports' : 'requires'} ${first.text} at run time`)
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
