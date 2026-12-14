/**
 * Who may use the photo store's SDK, `@vercel/blob`: nothing deletes a file from the store, ever, and three files
 * hold every call. `src/catalog/blob.ts` (the server's side: `head`, `BlobNotFoundError`, `handleUpload`),
 * `src/catalog/upload.ts` (the browser's upload call, `upload`) and `scripts/importShopifyBlob.ts` (the Shopify
 * import's `put`). Any other file that imports, re-exports or requires the package, by any of its entries, is a
 * problem, and so is any name those three take beyond their own, `del` above all, a namespace import
 * (`import * as`) or a default one. Pure: files in, problems out; `blobImports.test.ts` walks `src/` and
 * `scripts/`. Parsed with TypeScript's parser, so a comment or a string never counts.
 */
import ts from 'typescript'

const PACKAGE = /^@vercel\/blob(?:\/.*)?$/

/** Each file allowed to use the SDK, and exactly the names it may import from each entry. */
const ALLOWED: Record<string, Record<string, string[]>> = {
  'src/catalog/blob.ts': { '@vercel/blob': ['BlobError', 'BlobNotFoundError', 'head'], '@vercel/blob/client': ['handleUpload'] },
  'src/catalog/upload.ts': { '@vercel/blob/client': ['upload'] },
  'scripts/importShopifyBlob.ts': { '@vercel/blob': ['put'] },
}

export type BlobImportProblem = { path: string; line: number; what: string }

/** What a file does with the SDK that it may not. `path` is relative to the repo, with forward slashes. */
export function blobImportProblems(path: string, source: string): BlobImportProblem[] {
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const problems: BlobImportProblem[] = []
  const allowed = ALLOWED[path]
  const report = (node: ts.Node, what: string) => problems.push({ path, line: file.getLineAndCharacterOfPosition(node.getStart()).line + 1, what })

  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && PACKAGE.test(node.moduleSpecifier.text)) {
      const entry = node.moduleSpecifier.text
      const names = allowed?.[entry]
      const clause = node.importClause
      if (!names) report(node, `imports ${entry}`)
      else if (!clause || clause.name || !clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) report(node, `imports ${entry} other than by name`)
      else
        for (const element of clause.namedBindings.elements) {
          const name = (element.propertyName ?? element.name).text
          if (!names.includes(name)) report(element, `imports ${name} from ${entry}`)
        }
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      const target = node.moduleReference.expression
      if (ts.isStringLiteral(target) && PACKAGE.test(target.text)) report(node, `imports ${target.text} with import =`)
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && PACKAGE.test(node.moduleSpecifier.text)) {
      report(node, `re-exports ${node.moduleSpecifier.text}`)
    } else if (ts.isCallExpression(node)) {
      const [first] = node.arguments
      const dynamic = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const required = ts.isIdentifier(node.expression) && node.expression.text === 'require'
      if ((dynamic || required) && first && ts.isStringLiteralLike(first) && PACKAGE.test(first.text)) report(node, `${dynamic ? 'imports' : 'requires'} ${first.text} at run time`)
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal) && PACKAGE.test(node.argument.literal.text)) {
      // a type from the package is harmless, but only the two files have any business with it
      if (!allowed) report(node, `imports a type from ${node.argument.literal.text}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return problems
}
