/**
 * The guard check: every server action and every route handler starts with `await requireSectionForAction(…)`,
 * the one place roles are enforced for them. Pure: files in, problems out. scripts/verify-guards.ts walks src/.
 *
 * Files are parsed with TypeScript's parser, not matched as text, so a comment or a string never counts:
 * a directive is a real directive, a guard is a real call.
 */
import ts from 'typescript'

export interface SourceFile {
  /** Relative to the repo, with forward slashes: 'src/orders/actions.ts'. */
  path: string
  source: string
}

export interface Problem {
  path: string
  line: number
  what: string
}

/** The next-auth handler answers sign-in itself. */
const AUTH_ROUTES = 'src/app/api/auth/'

/** A route file anywhere in the App Router: its exported HTTP methods answer requests. */
const ROUTE_FILE = /^src\/app\/(?:.+\/)?route\.[cm]?[jt]sx?$/

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'])

/** The exact opt-out, on the first line: `// public: <reason>`. */
const PUBLIC = /^\/\/ public: (\S.*)$/

const GUARD = 'requireSectionForAction'
const GUARD_MODULE = '@/auth/access'

const NOT_GUARDED = `does not start with await ${GUARD}`

type FunctionNode = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration

function scriptKind(path: string): ts.ScriptKind {
  if (/\.[cm]?tsx$|\.jsx$/.test(path)) return ts.ScriptKind.TSX
  if (/\.[cm]?js$/.test(path)) return ts.ScriptKind.JS
  return ts.ScriptKind.TS
}

/** `'use server'` as a directive: a string statement in the prologue of the file or of a function body. */
function hasUseServer(statements: ts.NodeArray<ts.Statement>): boolean {
  for (const statement of statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isStringLiteral(statement.expression)) return false
    if (statement.expression.text === 'use server') return true
  }
  return false
}

/** The statements after a body's prologue of directives. */
function afterPrologue(statements: ts.NodeArray<ts.Statement>): ts.Statement[] {
  let i = 0
  while (i < statements.length && ts.isExpressionStatement(statements[i]) && ts.isStringLiteral((statements[i] as ts.ExpressionStatement).expression)) i++
  return statements.slice(i)
}

/** `await requireSectionForAction('<section>')`, the section written out. */
function isGuardCall(expression: ts.Expression | undefined): boolean {
  if (!expression || !ts.isAwaitExpression(expression)) return false
  const call = expression.expression
  return ts.isCallExpression(call)
    && ts.isIdentifier(call.expression)
    && call.expression.text === GUARD
    && call.arguments.length === 1
    && ts.isStringLiteral(call.arguments[0])
}

/** The guard as a whole statement: `await guard(…)`, or `const user = await guard(…)` as its first declaration. */
function isGuardStatement(statement: ts.Statement | undefined): boolean {
  if (!statement) return false
  if (ts.isExpressionStatement(statement)) return isGuardCall(statement.expression)
  if (ts.isVariableStatement(statement)) return isGuardCall(statement.declarationList.declarations[0]?.initializer)
  return false
}

const isAsync = (fn: FunctionNode) => fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) ?? false

/** Code that runs something: a call, a new, an await or a tagged template, anywhere inside the node. */
function runsCode(node: ts.Node): boolean {
  if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isAwaitExpression(node) || ts.isTaggedTemplateExpression(node)) return true
  return ts.forEachChild(node, runsCode) ?? false
}

/** A block that never falls through: its last statement returns or throws. */
const alwaysExits = (block: ts.Block) => {
  const last = block.statements[block.statements.length - 1]
  return last !== undefined && (ts.isReturnStatement(last) || ts.isThrowStatement(last))
}

/**
 * A try that starts with the guard lets a refusal stop the action: nothing runs after the try unless its
 * catch always exits, and its finally (which runs after a refusal too) calls nothing.
 */
function tryKeepsRefusal(statement: ts.TryStatement, isLast: boolean): boolean {
  if (statement.finallyBlock && runsCode(statement.finallyBlock)) return false
  return isLast || !statement.catchClause || alwaysExits(statement.catchClause.block)
}

/**
 * Why the function is not guarded, or null when it is: it must be async, run nothing in its parameters, and its
 * first statement, at top level or first inside a try that keeps the refusal, must await the guard.
 */
function guardProblem(fn: FunctionNode): string | null {
  if (fn.parameters.some(runsCode)) return `runs code in its parameters before await ${GUARD}`
  if (!isAsync(fn) || !fn.body || !ts.isBlock(fn.body)) return NOT_GUARDED
  const body = afterPrologue(fn.body.statements)
  const [first] = body
  if (first && ts.isTryStatement(first)) {
    return isGuardStatement(first.tryBlock.statements[0]) && tryKeepsRefusal(first, body.length === 1) ? null : NOT_GUARDED
  }
  return isGuardStatement(first) ? null : NOT_GUARDED
}

/** Every name a binding declares: `{ GET, post: POST }` → GET, POST. */
function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text]
  return name.elements.flatMap((element) => (ts.isOmittedExpression(element) ? [] : boundNames(element.name)))
}

function unwrap(expression: ts.Expression): ts.Expression {
  while (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression)) expression = expression.expression
  return expression
}

const asFunction = (expression: ts.Expression | undefined): FunctionNode | null => {
  if (!expression) return null
  const inner = unwrap(expression)
  return ts.isArrowFunction(inner) || ts.isFunctionExpression(inner) ? inner : null
}

const hasModifier = (node: ts.Node, kind: ts.SyntaxKind) => ts.canHaveModifiers(node) && (ts.getModifiers(node)?.some((m) => m.kind === kind) ?? false)

/** The guard reaches this file only as the named import from '@/auth/access', unrenamed, and nothing else declares the name. */
function guardIsReal(file: ts.SourceFile): boolean {
  let imported = false
  let shadowed = false
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      const from = ts.isStringLiteral(node.moduleSpecifier) ? node.moduleSpecifier.text : ''
      const clause = node.importClause
      if (clause?.name?.text === GUARD) shadowed = true
      const bindings = clause?.namedBindings
      if (bindings && ts.isNamespaceImport(bindings) && bindings.name.text === GUARD) shadowed = true
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (element.name.text !== GUARD) continue
          const real = from === GUARD_MODULE && !element.propertyName && !clause.isTypeOnly && !element.isTypeOnly
          if (real) imported = true
          else shadowed = true
        }
      }
      return
    }
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name?.text === GUARD) shadowed = true
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && boundNames(node.name).includes(GUARD)) shadowed = true
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left) && node.left.text === GUARD) shadowed = true
    ts.forEachChild(node, visit)
  }
  visit(file)
  return imported && !shadowed
}

/** A top-level function by its local name: a function declaration, or a const holding a function. */
function localFunction(file: ts.SourceFile, name: string): FunctionNode | null {
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name && statement.body) return statement
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && declaration.name.text === name) return asFunction(declaration.initializer)
      }
    }
  }
  return null
}

interface Export {
  /** The name it is exported under ('default' for a default export). */
  name: string
  node: ts.Node
  /** The function, or null when the check cannot read what is exported. */
  fn: FunctionNode | null
  /** Why it cannot be read, when fn is null. */
  unreadable?: string
}

/** Every runtime export of the file. Types are skipped; anything the check cannot follow comes back with fn null. */
function exportsOf(file: ts.SourceFile): Export[] {
  const out: Export[] = []
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      if (!statement.body) continue // an overload signature, or declare
      const name = hasModifier(statement, ts.SyntaxKind.DefaultKeyword) ? 'default' : (statement.name?.text ?? 'default')
      out.push({ name, node: statement, fn: statement })
    } else if (ts.isVariableStatement(statement) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      if (hasModifier(statement, ts.SyntaxKind.DeclareKeyword)) continue
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) {
          for (const name of boundNames(declaration.name)) out.push({ name, node: declaration, fn: null, unreadable: 'is a destructured export the check cannot read' })
          continue
        }
        const fn = asFunction(declaration.initializer)
        out.push({ name: declaration.name.text, node: declaration, fn, unreadable: fn ? undefined : 'is not a function written out here' })
      }
    } else if (ts.isExportAssignment(statement)) {
      const value = unwrap(statement.expression)
      const fn = asFunction(value) ?? (ts.isIdentifier(value) ? localFunction(file, value.text) : null)
      out.push({ name: 'default', node: statement, fn, unreadable: 'is not a function written out here' })
    } else if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
      if (statement.moduleSpecifier || !statement.exportClause) {
        out.push({ name: '*', node: statement, fn: null, unreadable: 're-exports from another file, which the check cannot follow' })
        continue
      }
      if (!ts.isNamedExports(statement.exportClause)) {
        out.push({ name: '*', node: statement, fn: null, unreadable: 'is an export the check cannot read' })
        continue
      }
      for (const element of statement.exportClause.elements) {
        if (element.isTypeOnly) continue
        const local = (element.propertyName ?? element.name).getText(file)
        out.push({ name: element.name.getText(file), node: element, fn: localFunction(file, local), unreadable: 'is not a function written out in this file' })
      }
    } else if ((ts.isClassDeclaration(statement) || ts.isEnumDeclaration(statement)) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      out.push({ name: statement.name?.text ?? 'default', node: statement, fn: null, unreadable: 'is not a function' })
    }
  }
  return out
}

/** The functions with a 'use server' directive of their own. */
function inlineActions(file: ts.SourceFile): FunctionNode[] {
  const found: FunctionNode[] = []
  const visit = (node: ts.Node) => {
    if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node))
      && node.body && ts.isBlock(node.body) && hasUseServer(node.body.statements)) found.push(node)
    ts.forEachChild(node, visit)
  }
  visit(file)
  return found
}

function functionName(fn: FunctionNode, file: ts.SourceFile): string {
  if (fn.name) return fn.name.getText(file)
  const parent = fn.parent
  if (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) return parent.name.getText(file)
  return 'an inline action'
}

/** The problems in one file, or null when it holds no action and no route. */
function checkFile({ path, source }: SourceFile): Problem[] | null {
  if (path.startsWith('src/pages/')) {
    return [{ path, line: 1, what: 'is a Pages Router file: this app has only the App Router, and the check does not read them' }]
  }
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, scriptKind(path))
  const lineOf = (node: ts.Node) => file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1
  const fileAction = hasUseServer(file.statements)
  const isRoute = ROUTE_FILE.test(path) && !path.startsWith(AUTH_ROUTES)
  const inline = inlineActions(file)
  if (!fileAction && !isRoute && inline.length === 0) return null

  const problems: Problem[] = []
  const checked = new Set<FunctionNode>()
  const check = (name: string, node: ts.Node, fn: FunctionNode | null, unreadable = 'cannot be read') => {
    if (fn) checked.add(fn)
    const problem = fn ? guardProblem(fn) : unreadable
    if (problem) problems.push({ path, line: lineOf(node), what: `${name} ${problem}` })
  }

  for (const entry of exportsOf(file)) {
    // A route file answers only through its HTTP methods; a '*' re-export could be one of them
    if (fileAction || (isRoute && (HTTP_METHODS.has(entry.name) || entry.name === '*'))) check(entry.name, entry.node, entry.fn, entry.unreadable)
  }
  for (const fn of inline) if (!checked.has(fn)) check(functionName(fn, file), fn, fn)

  if (problems.length === 0 && checked.size > 0 && !guardIsReal(file)) {
    problems.push({ path, line: 1, what: `does not import ${GUARD} from '${GUARD_MODULE}', or declares that name again` })
  }
  return problems.sort((a, b) => a.line - b.line)
}

export function checkGuards(files: readonly SourceFile[]): { problems: Problem[]; publicFiles: { path: string; reason: string }[] } {
  const problems: Problem[] = []
  const publicFiles: { path: string; reason: string }[] = []
  for (const file of files) {
    const optOut = PUBLIC.exec(file.source.split('\n', 1)[0].trimEnd())
    const found = checkFile(file)
    if (!found) continue
    if (optOut) publicFiles.push({ path: file.path, reason: optOut[1] })
    else problems.push(...found)
  }
  return { problems, publicFiles }
}
