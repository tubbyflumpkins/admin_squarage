/**
 * The kit rule: outside the kit, a page arranges kit parts and never styles anything itself.
 * Pure: source text in, violations out. scripts/verify-kit-rule.ts walks the files.
 */

export interface Violation {
  file: string
  line: number
  found: string
  why: 'class' | 'element'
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

/** The raw elements a page must not use: the kit has a part for each. */
const RAW_ELEMENTS = /<(button|input|select|textarea|table)(?![\w$-])/g

/** Class helpers whose string arguments are class names. Strings inside any other call are not read. */
const HELPERS = new Set(['cn', 'clsx', 'classNames', 'classnames', 'cx', 'twMerge', 'twJoin'])

/** A class with its variant prefixes and important marks already stripped. */
export function isLayoutClass(token: string): boolean {
  if (LAYOUT_WORDS.has(token)) return true
  const base = token.startsWith('-') ? token.slice(1) : token
  return LAYOUT_PREFIXES.some((prefix) => base.startsWith(prefix) && base.length > prefix.length)
}

/** `md:hover:!bg-white` → `bg-white`: the part after the last colon outside brackets, without `!`. */
function baseClass(token: string): string {
  let depth = 0
  let start = 0
  for (let i = 0; i < token.length; i++) {
    const c = token[i]
    if (c === '[' || c === '(') depth++
    else if (c === ']' || c === ')') depth--
    else if (c === ':' && depth === 0) start = i + 1
  }
  return token.slice(start).replace(/^!/, '').replace(/!$/, '')
}

const isIdent = (c: string | undefined) => c !== undefined && /[\w$]/.test(c)

export function findKitRuleViolations(source: string, file: string): Violation[] {
  if (EXEMPT.some((path) => file.startsWith(path))) return []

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

  for (const match of source.matchAll(/className\s*=\s*/g)) {
    const before = source[match.index - 1]
    if (isIdent(before) || before === '-') continue
    const at = match.index + match[0].length
    const c = source[at]
    if (c === '"' || c === "'") readString(at, true)
    else if (c === '{') readExpression(at + 1, '}', true)
  }

  for (const match of source.matchAll(RAW_ELEMENTS)) {
    found.push({ offset: match.index, violation: { file, line: lineOf(match.index), found: `<${match[1]}`, why: 'element' } })
  }

  return found.sort((a, b) => a.offset - b.offset).map((f) => f.violation)
}
