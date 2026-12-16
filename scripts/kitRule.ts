/**
 * The kit rule: outside the kit, a page arranges kit parts and never styles anything itself.
 * Pure: source text in, violations out. scripts/verify-kit-rule.ts walks the files.
 */

export interface Violation {
  file: string
  line: number
  found: string
  why: 'class' | 'element' | 'html' | 'style' | 'constant' | 'css' | 'email'
}

/** Files that may style things themselves: the kit, and the two shell parts that are kit-like. */
export const EXEMPT: readonly string[] = ['src/kit/', 'src/shell/Navigation.tsx', 'src/shell/AccountMenu.tsx']

const LAYOUT_WORDS = new Set([
  'flex', 'inline-flex', 'grid', 'block', 'inline-block', 'hidden', 'contents',
  'relative', 'absolute', 'sticky', 'fixed', 'truncate', 'sr-only', 'grow', 'shrink',
])

const LAYOUT_PREFIXES = [
  'flex-', 'grid-', 'col-', 'row-', 'gap-', 'space-', 'items-', 'justify-', 'self-', 'place-', 'content-',
  'order-', 'basis-', 'grow-', 'shrink-',
  'm-', 'mx-', 'my-', 'mt-', 'mr-', 'mb-', 'ml-', 'p-', 'px-', 'py-', 'pt-', 'pr-', 'pb-', 'pl-',
  'w-', 'h-', 'min-w-', 'min-h-', 'max-w-', 'max-h-', 'size-',
  'inset-', 'top-', 'right-', 'bottom-', 'left-', 'z-', 'overflow-',
]

/** The raw elements a page must not use: the kit has a part for each, and a page has no stylesheet of its own. */
const RAW_ELEMENTS = /<(button|input|select|textarea|table|style)(?![\w$-])/g

/** Raw HTML: markup the rule cannot read. */
const RAW_HTML = /\bdangerouslySetInnerHTML\b/g

/** Class helpers whose string arguments are class names. Strings inside any other call are not read. */
const HELPERS = new Set(['cn', 'clsx', 'classNames', 'classnames', 'cx', 'twMerge', 'twJoin'])

/** Prefixes that look like layout but are not: an inset ring or shadow, and generated content. */
const NOT_LAYOUT_PREFIXES = ['inset-ring', 'inset-shadow', 'content-[', 'content-(']

/** A class with its variant prefixes and important marks already stripped. */
export function isLayoutClass(token: string): boolean {
  if (LAYOUT_WORDS.has(token)) return true
  const base = token.startsWith('-') ? token.slice(1) : token
  if (NOT_LAYOUT_PREFIXES.some((prefix) => base.startsWith(prefix))) return false
  return LAYOUT_PREFIXES.some((prefix) => base.startsWith(prefix) && base.length > prefix.length)
}

/** The one stylesheet: any other .css file under src/ (a CSS module included) is a violation. */
export function isForbiddenCssFile(path: string): boolean {
  return path.startsWith('src/') && path.endsWith('.css') && path !== 'src/app/globals.css'
}

/** Inline style keys a page may set: layout values the classes cannot express. */
export const STYLE_LAYOUT_KEYS: ReadonlySet<string> = new Set([
  'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight', 'gridTemplateColumns', 'gridTemplateRows',
  'gridColumn', 'gridRow', 'gap', 'flex', 'flexBasis', 'order', 'top', 'right', 'bottom', 'left',
])

/** Classes that are decoration, not layout: a string holding one of these looks like a class constant. */
const DECORATION_PREFIXES = ['bg-', 'text-', 'font-', 'opacity-', 'tracking-', 'leading-', 'divide-', 'fill-', 'stroke-', 'underline-']
const DECORATION_STEMS = ['rounded', 'border', 'shadow', 'ring', 'outline']
const DECORATION_WORDS = new Set(['underline', 'italic', 'uppercase'])

function isDecoration(base: string): boolean {
  return DECORATION_WORDS.has(base)
    || DECORATION_PREFIXES.some((p) => base.startsWith(p) && base.length > p.length)
    || DECORATION_STEMS.some((stem) => base === stem || base.startsWith(`${stem}-`))
}

/** A class name with its variants stripped: an optional `!` or `-`, a name, an optional `/opacity` and bracketed or parenthesised value. */
const BASE_SHAPE = /^!?-?[a-z][a-z0-9.-]*(?:\/[a-z0-9.]+)?(?:-?\[[^\]\s]+\]|-?\([^)\s]+\))?(?:\/[a-z0-9.]+)?!?$/

/** One variant: `md`, `hover`, `*`, `group-hover/item`, `data-[state=open]`, `[&>p]`. */
const VARIANT_SHAPE = /^(?:[a-z0-9@*-]+(?:-?\[[^\]\s]+\])?|\[[^\]\s]+\])(?:\/[\w-]+)?$/

/** Bare classes that are also plain words. Each counts only in a string made wholly of classes. */
const BARE_CLASSES = new Set([...LAYOUT_WORDS, 'rounded', 'border', 'shadow', 'ring', 'outline', 'italic', 'underline', 'uppercase', 'lowercase', 'capitalize'])

/**
 * How much a token looks like a real class: 'strong' when only a class looks like it (a variant, a hyphen,
 * a bracket, a slash: `md:flex`, `text-sm`, `w-[3px]`), 'plain' for a bare class that is also an English word
 * (`border`, `flex`), else null.
 */
function classLook(token: string): 'strong' | 'plain' | null {
  const { variants, base } = splitClass(token)
  if (!BASE_SHAPE.test(base) || !variants.every((v) => VARIANT_SHAPE.test(v))) return null
  const name = base.replace(/^!?-?/, '').replace(/!$/, '')
  if (variants.length > 0 || /-.|[[(/]/.test(name)) return 'strong'
  return BARE_CLASSES.has(name) ? 'plain' : null
}

/**
 * A string that reads as a list of classes with some decoration in it: two or more tokens shaped like real
 * classes, at least one of them decoration. A bare word (`border`, `ring`) counts only when every token in
 * the string is a class, so a phrase like 'thin border around the ring' is words, not classes.
 */
function isClassConstant(tokens: readonly string[]): boolean {
  const looks = tokens.map(classLook)
  const allClasses = looks.every((look) => look !== null)
  const counted = tokens.filter((_, i) => looks[i] === 'strong' || (looks[i] === 'plain' && allClasses))
  return counted.length >= 2 && counted.some((t) => isDecoration(baseClass(t)))
}

/** `md:hover:!bg-white` → variants ['md', 'hover'] and base `!bg-white`: split at the colons outside brackets. */
function splitClass(token: string): { variants: string[]; base: string } {
  const variants: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < token.length; i++) {
    const c = token[i]
    if (c === '[' || c === '(') depth++
    else if (c === ']' || c === ')') depth--
    else if (c === ':' && depth === 0) {
      variants.push(token.slice(start, i))
      start = i + 1
    }
  }
  return { variants, base: token.slice(start) }
}

/** `md:hover:!bg-white` → `bg-white`: the base without variants or `!`. */
function baseClass(token: string): string {
  return splitClass(token).base.replace(/^!/, '').replace(/!$/, '')
}

const isIdent = (c: string | undefined) => c !== undefined && /[\w$]/.test(c)

/**
 * An email template: a file named `*.email.ts` holds HTML for mail clients, never rendered in the app, so its
 * markup is not scanned. It may not live under `src/app`, where it would sit among pages: there it is refused.
 * It holds template strings only, so any import (a statement or a dynamic `import(…)`), a re-export
 * (`export … from`), `require(…)`, `createElement`, `className` and `dangerouslySetInnerHTML` are refused: those
 * would bring in code or make it a component, which the scan would then not read. HTML's own `class=` and
 * `style=` are fine.
 */
export const EMAIL_TEMPLATE_SUFFIX = '.email.ts'

// `word` is where the violation is reported, when the match starts before it
const NOT_IN_A_TEMPLATE: { token: string; word?: string; pattern: RegExp }[] = [
  // A statement: at a line's start or after ; { }, not import.meta or import(…)
  { token: 'import', word: 'import', pattern: /(?:^|[;{}])[ \t]*import\b(?![ \t]*[.(])/gm },
  { token: 'import', pattern: /\bimport\s*\(/g },
  // export { a } from '…', export * from '…', export type { A } from '…': a statement up to a quoted source
  { token: 're-export', word: 'export', pattern: /(?:^|[;{}])[ \t]*export\b[^;'"`]*?\bfrom\s*['"]/gm },
  { token: 'require', pattern: /\brequire\s*\(/g },
  { token: 'createElement', pattern: /\bcreateElement\b/g },
  { token: 'className', pattern: /\bclassName\b/g },
  { token: 'dangerouslySetInnerHTML', pattern: /\bdangerouslySetInnerHTML\b/g },
]

function emailTemplateViolations(source: string, file: string): Violation[] {
  const found: { offset: number; violation: Violation }[] = []
  for (const { token, word, pattern } of NOT_IN_A_TEMPLATE) {
    for (const match of source.matchAll(pattern)) {
      const offset = match.index + Math.max(0, match[0].indexOf(word ?? token))
      const line = source.slice(0, offset).split('\n').length
      found.push({ offset, violation: { file, line, found: `${token} in an email template`, why: 'email' } })
    }
  }
  return found.sort((a, b) => a.offset - b.offset).map((f) => f.violation)
}

export function findKitRuleViolations(source: string, file: string): Violation[] {
  if (EXEMPT.some((path) => file.startsWith(path))) return []
  const name = file.slice(file.lastIndexOf('/') + 1)
  if (name.endsWith(EMAIL_TEMPLATE_SUFFIX) && name.length > EMAIL_TEMPLATE_SUFFIX.length) {
    if (file.startsWith('src/app/')) return [{ file, line: 1, found: 'an email template under src/app', why: 'email' }]
    return emailTemplateViolations(source, file)
  }

  const lineStarts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1)
  const lineOf = (offset: number) => {
    let lo = 0
    let hi = lineStarts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (lineStarts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }

  const found: { offset: number; violation: Violation }[] = []

  /** Every class in source[from, to) that is not a layout class. */
  const checkClasses = (from: number, to: number) => {
    for (const match of source.slice(from, to).matchAll(/\S+/g)) {
      if (isLayoutClass(baseClass(match[0]))) continue
      const offset = from + match.index
      found.push({ offset, violation: { file, line: lineOf(offset), found: match[0], why: 'class' } })
    }
  }

  const skipSpace = (i: number) => {
    while (i < source.length && /\s/.test(source[i])) i++
    return i
  }

  /** A string compared with == or != is a value, not a class. */
  const isCompared = (start: number, end: number) => {
    let before = start - 1
    while (before >= 0 && /\s/.test(source[before])) before--
    const after = skipSpace(end)
    return (source[before] === '=' && (source[before - 1] === '=' || source[before - 1] === '!'))
      || /^[=!]=/.test(source.slice(after, after + 2))
  }

  /** Reads a quoted string opening at i; returns the index after its closing quote. */
  const readString = (i: number, check: boolean): number => {
    const quote = source[i]
    let j = i + 1
    while (j < source.length && source[j] !== quote) j += source[j] === '\\' ? 2 : 1
    if (check && !isCompared(i, j + 1)) checkClasses(i + 1, j)
    return j + 1
  }

  /** Reads a template literal opening at i: its static parts and the strings inside its ${…} parts are checked. */
  const readTemplate = (i: number, check: boolean): number => {
    let j = i + 1
    let partStart = j
    while (j < source.length && source[j] !== '`') {
      if (source[j] === '\\') j += 2
      else if (source[j] === '$' && source[j + 1] === '{') {
        if (check) checkClasses(partStart, j)
        j = readExpression(j + 2, '}', check)
        partStart = j
      } else j++
    }
    if (check) checkClasses(partStart, j)
    return j + 1
  }

  /** Reads JavaScript up to the closer, checking the strings in it if check is set. Returns the index after the closer. */
  function readExpression(i: number, closer: string, check: boolean): number {
    while (i < source.length) {
      const c = source[i]
      if (c === closer) return i + 1
      if (c === '"' || c === "'") i = readString(i, check)
      else if (c === '`') i = readTemplate(i, check)
      else if (c === '/' && source[i + 1] === '/') i = source.indexOf('\n', i) === -1 ? source.length : source.indexOf('\n', i)
      else if (c === '/' && source[i + 1] === '*') i = source.indexOf('*/', i) === -1 ? source.length : source.indexOf('*/', i) + 2
      else if (c === '(' || c === '[') {
        let before = i - 1
        while (before >= 0 && /\s/.test(source[before])) before--
        let nameStart = before
        while (isIdent(source[nameStart - 1])) nameStart--
        const name = isIdent(source[before]) ? source.slice(nameStart, before + 1) : ''
        // A call to anything but a class helper, or an index like map['key'], is not read
        const opaque = c === '(' ? name !== '' && !HELPERS.has(name) : name !== '' || source[before] === ')' || source[before] === ']'
        i = readExpression(i + 1, c === '(' ? ')' : ']', check && !opaque)
      } else if (c === '{') i = readExpression(i + 1, '}', check)
      else i++
    }
    return i
  }

  // The className values read above; their strings are classes, not constants
  const classNameRanges: [number, number][] = []
  for (const match of source.matchAll(/className\s*=\s*/g)) {
    const before = source[match.index - 1]
    if (isIdent(before) || before === '-') continue
    const at = match.index + match[0].length
    const c = source[at]
    if (c === '"' || c === "'") classNameRanges.push([at, readString(at, true)])
    else if (c === '{') classNameRanges.push([at, readExpression(at + 1, '}', true)])
  }

  // Inline style: every key of a literal object must be a layout key. A spread or a variable is not read.
  for (const match of source.matchAll(/style\s*=\s*\{\s*\{/g)) {
    const before = source[match.index - 1]
    if (isIdent(before) || before === '-') continue
    for (const { key, offset } of objectKeys(source, match.index + match[0].length)) {
      if (STYLE_LAYOUT_KEYS.has(key)) continue
      found.push({ offset, violation: { file, line: lineOf(offset), found: `style: ${key}`, why: 'style' } })
    }
  }

  // Class constants: a string anywhere else that reads as classes with decoration in it
  for (const { start, text } of stringLiterals(source)) {
    if (classNameRanges.some(([from, to]) => start >= from && start < to)) continue
    if (/(?:\bfrom|\bimport|\brequire\()\s*$/.test(source.slice(Math.max(0, start - 12), start))) continue
    const tokens = text.split(/\s+/).filter(Boolean)
    if (!isClassConstant(tokens)) continue
    found.push({ offset: start, violation: { file, line: lineOf(start), found: tokens.join(' '), why: 'constant' } })
  }

  for (const match of source.matchAll(RAW_ELEMENTS)) {
    found.push({ offset: match.index, violation: { file, line: lineOf(match.index), found: `<${match[1]}`, why: 'element' } })
  }
  for (const match of source.matchAll(RAW_HTML)) {
    found.push({ offset: match.index, violation: { file, line: lineOf(match.index), found: match[0], why: 'html' } })
  }

  return found.sort((a, b) => a.offset - b.offset).map((f) => f.violation)
}

/** Skips a quoted string opening at i; returns the index after it. */
function skipString(source: string, i: number): number {
  const quote = source[i]
  let j = i + 1
  while (j < source.length && source[j] !== quote && source[j] !== '\n') j += source[j] === '\\' ? 2 : 1
  return j + 1
}

/** The keys at the top level of an object literal whose body starts at i, with their offsets. */
function objectKeys(source: string, i: number): { key: string; offset: number }[] {
  const keys: { key: string; offset: number }[] = []
  let depth = 0
  let segment = i
  const take = (end: number) => {
    const text = source.slice(segment, end)
    const lead = text.length - text.trimStart().length
    const m = /^\s*(?:(['"])([^'"]+)\1|([A-Za-z_$][\w$]*))\s*(?::|$)/.exec(text)
    if (m && !text.trimStart().startsWith('...')) keys.push({ key: m[2] ?? m[3], offset: segment + lead })
  }
  while (i < source.length) {
    const c = source[i]
    if (c === '"' || c === "'" || c === '`') {
      i = c === '`' ? skipTemplate(source, i) : skipString(source, i)
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') {
      if (depth === 0) {
        take(i)
        return keys
      }
      depth--
    } else if (c === ',' && depth === 0) {
      take(i)
      segment = i + 1
    }
    i++
  }
  return keys
}

function skipTemplate(source: string, i: number): number {
  let j = i + 1
  let depth = 0
  while (j < source.length) {
    const c = source[j]
    if (c === '\\') j += 2
    else if (depth === 0 && c === '`') return j + 1
    else if (c === '$' && source[j + 1] === '{') {
      depth++
      j += 2
    } else if (depth > 0 && c === '}') {
      depth--
      j++
    } else j++
  }
  return j
}

/** Characters after which a `/` starts a regular expression, not a division. */
const BEFORE_REGEX = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', '}', ';', '+', '-', '*', '%', '>', '~', '^'])

/**
 * Every string literal in the source, comments and regular expressions skipped. A template is given as its
 * static parts joined by a space, and the strings inside its ${…} parts are given too.
 */
function stringLiterals(source: string): { start: number; text: string }[] {
  const out: { start: number; text: string }[] = []
  const lex = (i: number, closer: string | null): number => {
    while (i < source.length) {
      const c = source[i]
      if (closer !== null && c === closer) return i + 1
      if (c === '"' || c === "'") {
        const end = skipString(source, i)
        out.push({ start: i, text: source.slice(i + 1, end - 1) })
        i = end
      } else if (c === '`') {
        const start = i
        const parts: string[] = []
        let j = i + 1
        let partStart = j
        while (j < source.length && source[j] !== '`') {
          if (source[j] === '\\') j += 2
          else if (source[j] === '$' && source[j + 1] === '{') {
            parts.push(source.slice(partStart, j))
            j = lex(j + 2, '}')
            partStart = j
          } else j++
        }
        parts.push(source.slice(partStart, j))
        out.push({ start, text: parts.join(' ') })
        i = j + 1
      } else if (c === '/' && source[i + 1] === '/') {
        const nl = source.indexOf('\n', i)
        i = nl === -1 ? source.length : nl
      } else if (c === '/' && source[i + 1] === '*') {
        const end = source.indexOf('*/', i + 2)
        i = end === -1 ? source.length : end + 2
      } else if (c === '/') {
        let b = i - 1
        while (b >= 0 && /\s/.test(source[b])) b--
        const prev = b >= 0 ? source[b] : ''
        const word = /(?:return|typeof|case|in|of)$/.test(source.slice(Math.max(0, b - 6), b + 1))
        if (BEFORE_REGEX.has(prev) || word) {
          // A regular expression: on to its closing slash, not counting one inside [...]
          let j = i + 1
          let inClass = false
          while (j < source.length && source[j] !== '\n') {
            if (source[j] === '\\') j++
            else if (source[j] === '[') inClass = true
            else if (source[j] === ']') inClass = false
            else if (source[j] === '/' && !inClass) break
            j++
          }
          i = j + 1
        } else i++
      } else if (c === '{' && closer === '}') {
        i = lex(i + 1, '}')
      } else i++
    }
    return i
  }
  lex(0, null)
  return out
}
