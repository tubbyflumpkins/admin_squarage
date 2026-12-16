import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EMAIL_TEMPLATE_SUFFIX, EXEMPT, findKitRuleViolations, isForbiddenCssFile, isLayoutClass } from './kitRule'

const v = (src: string, file = 'src/app/(office)/orders/page.tsx') => findKitRuleViolations(src, file).map((x) => x.found)

test('layout classes pass', () => expect(v('<div className="grid grid-cols-3 gap-6 md:grid-cols-2 -mt-2 min-w-0" />')).toEqual([]))
test('a home-made card is caught, class by class', () => expect(v('<div className="rounded-2xl border bg-white p-4" />')).toEqual(['rounded-2xl', 'border', 'bg-white']))
test('prefixes do not hide a class', () => expect(v('<div className="flex hover:bg-gray-100 md:text-lg" />')).toEqual(['hover:bg-gray-100', 'md:text-lg']))
test('template literals: the static parts are checked', () => expect(v('<div className={`flex shadow-lg ${wide ? "w-full" : ""}`} />')).toEqual(['shadow-lg']))
test('raw controls are caught', () => expect(v('<form><input name="a" /><button>Go</button><table /></form>')).toEqual(['<input', '<button', '<table']))
test('the kit and the shell are exempt', () => { expect(v('<div className="rounded-2xl" />', 'src/kit/Card.tsx')).toEqual([]); expect(v('<nav className="bg-cream" />', 'src/shell/Navigation.tsx')).toEqual([]) })
test('violations carry their line', () => expect(findKitRuleViolations('<div>\n  <p className="text-red-500" />\n</div>', 'src/app/x.tsx')[0]).toMatchObject({ line: 2, found: 'text-red-500', why: 'class' }))

describe('the other ways to write a className', () => {
  test('quoted strings in braces', () => {
    expect(v(`<div className={'flex bg-white'} />`)).toEqual(['bg-white'])
    expect(v(`<div className={"grid shadow"} />`)).toEqual(['shadow'])
  })
  test('static strings handed to a helper', () => {
    expect(v(`<div className={cn('flex rounded', open && "bg-red-50", wide ? 'w-full' : 'text-sm')} />`)).toEqual(['rounded', 'bg-red-50', 'text-sm'])
    expect(v('<div className={clsx(`gap-2 border`, x)} />')).toEqual(['border'])
  })
  test('what it cannot read is not a violation', () => {
    expect(v('<div className={styles} />')).toEqual([])
    expect(v('<div className={pillClasses(tone)} />')).toEqual([])
    expect(v('<div className={a.b[c]} />')).toEqual([])
  })
  test('strings inside a template\'s ${…} parts are checked', () => {
    expect(v("<div className={`flex ${open ? 'bg-white' : ''}`} />")).toEqual(['bg-white'])
    expect(v("<div className={`grid ${cols === 3 ? 'grid-cols-3' : 'grid-cols-2'}`} />")).toEqual([])
  })
  test('a template nested inside ${…} has its static parts checked', () => expect(v('<div className={`flex ${a ? `ring-1 p-2 ${b ? "shadow" : ""}` : "bg-white"} italic`} />')).toEqual(['ring-1', 'shadow', 'bg-white', 'italic']))
  test('strings that are not classes are not read', () => {
    expect(v(`<div className={tab === 'orders' ? 'flex' : 'grid'} />`)).toEqual([])
    expect(v(`<div className={'notes' !== x ? 'flex' : 'grid'} />`)).toEqual([])
    expect(v(`<div className={cn(toneOf('warm bright'), 'flex border')} />`)).toEqual(['border'])
    expect(v(`<div className={cn(map['big box'], ['flex', 'shadow'])} />`)).toEqual(['shadow'])
  })
  test('important marks and arbitrary variants are stripped too', () => expect(v('<div className="!mt-2 mt-2! [&>p]:mb-1 [&>p]:text-sm" />')).toEqual(['[&>p]:text-sm']))
  test('a brace inside a string does not end the expression', () => expect(v(`<div className={x ? '}' : 'flex border'} />`)).toEqual(['}', 'border']))
  test('a multi-line className reports each class on its own line', () => {
    const found = findKitRuleViolations('<div\n  className="flex\n    bg-white"\n/>', 'src/app/x.tsx')
    expect(found).toEqual([{ file: 'src/app/x.tsx', line: 3, found: 'bg-white', why: 'class' }])
  })
  test('elements carry their line and kind', () => expect(findKitRuleViolations('<>\n<select>\n<textarea />\n</select></>', 'src/app/x.tsx')).toEqual([
    { file: 'src/app/x.tsx', line: 2, found: '<select', why: 'element' },
    { file: 'src/app/x.tsx', line: 3, found: '<textarea', why: 'element' },
  ]))
  test('closing tags, kit parts and longer names are not raw controls', () => expect(v('<Button>Go</Button><buttons /><tablet /><TextField />')).toEqual([]))
  test('the word className elsewhere is not a className', () => expect(v('const note = "use className to style"; <div data-className="bg-white" />')).toEqual([]))
})

describe('isLayoutClass', () => {
  test('the bare words and the prefixes', () => {
    for (const c of ['flex', 'inline-flex', 'grid', 'hidden', 'sr-only', 'truncate', 'grow', 'shrink', 'col-span-2', 'row-start-1', 'basis-1/2', 'max-w-[1400px]', 'size-4', 'inset-0', 'z-10', 'overflow-x-auto', '-mt-2', '-left-1', 'space-y-4', 'self-start']) expect(isLayoutClass(c)).toBe(true)
  })
  test('the look is not layout', () => {
    for (const c of ['border', 'rounded', 'bg-white', 'text-sm', 'font-medium', 'shadow', 'ring-1', 'opacity-50', 'italic', 'underline', 'ml', 'flexy', '-flex']) expect(isLayoutClass(c)).toBe(false)
  })
})

test('the exempt list is the kit and the two shell parts', () => expect(EXEMPT).toEqual(['src/kit/', 'src/shell/Navigation.tsx', 'src/shell/AccountMenu.tsx']))

describe('the holes closed in the final review', () => {
  test('a .css file under src/ other than globals.css is a violation, CSS modules included', () => {
    expect(isForbiddenCssFile('src/app/globals.css')).toBe(false)
    expect(isForbiddenCssFile('src/app/(office)/orders/page.module.css')).toBe(true)
    expect(isForbiddenCssFile('src/kit/extra.css')).toBe(true)
    expect(isForbiddenCssFile('src/app/(office)/orders/page.tsx')).toBe(false)
  })
  test('inline style takes layout keys only', () => {
    expect(v('<div style={{ width: 120, gridTemplateColumns: cols, gap: 8, top: 0 }} />')).toEqual([])
    expect(v("<div style={{ width: 120, color: 'red', backgroundColor: x }} />")).toEqual(['style: color', 'style: backgroundColor'])
    expect(v("<div style={{ 'font-size': 12, \"height\": 4 }} />")).toEqual(['style: font-size'])
    expect(v('<div style={{ width: calc(a, b), boxShadow: f({ x: 1, y: 2 }) }} />')).toEqual(['style: boxShadow'])
    expect(v('<div style={{ width, opacity }} />')).toEqual(['style: opacity'])
    expect(v('<div style={{ color: "red" }} />', 'src/kit/Card.tsx')).toEqual([])
  })
  test('what inline style it cannot read is not a violation', () => {
    expect(v('<div style={styles} />')).toEqual([])
    expect(v('<div style={{ ...base, width: 1 }} />')).toEqual([])
  })
  test('a class constant outside a className is caught, in .tsx and .ts files', () => {
    expect(v("const card = 'rounded-2xl border bg-white p-4'\nexport default function P() { return <div className={card} /> }")).toEqual(['rounded-2xl border bg-white p-4'])
    expect(v('export const look = "flex text-sm font-medium"', 'src/orders/look.ts')).toEqual(['flex text-sm font-medium'])
    expect(v('const c = `rounded-xl ${tone} border`', 'src/orders/look.ts')).toEqual(['rounded-xl border'])
    expect(v("const hover = 'hover:bg-gray-50 md:shadow'", 'src/orders/look.ts')).toEqual(['hover:bg-gray-50 md:shadow'])
  })
  test('strings that are not class constants pass', () => {
    for (const src of [
      "const a = 'Wrong email or password.'",
      "const a = 'flex gap-2 items-center'",
      "const a = 'rounded'",
      "const a = 'text and more'",
      "const a = '/orders /projects'",
      "const a = 'neutral green orange'",
      "// const a = 'rounded border'",
      "/* 'rounded border' */",
      "const re = /'rounded border'/",
      "const a = 'Sign-in: the user lookup failed'",
      "<div style={{ gridTemplateColumns: 'minmax(0,1fr) max-content' }} />",
      "import x from 'text-foo bar-baz'",
    ]) expect(v(src, 'src/orders/x.tsx')).toEqual([])
  })
  test('a className string is checked as a class, not again as a constant', () => {
    expect(v("<div className=\"flex border bg-white\" />")).toEqual(['border', 'bg-white'])
    expect(v("<div className={cn('flex rounded border')} />")).toEqual(['rounded', 'border'])
  })
  test('a class constant in the kit is fine', () => expect(v("const card = 'rounded-2xl border bg-white'", 'src/kit/Card.tsx')).toEqual([]))
  test('inset-ring, inset-shadow and arbitrary content are not layout', () => {
    for (const c of ['inset-ring-2', 'inset-ring-gray-200', 'inset-shadow-sm', "content-['']", 'content-(--label)']) expect(isLayoutClass(c)).toBe(false)
    for (const c of ['inset-0', 'inset-x-4', 'content-center', 'content-between']) expect(isLayoutClass(c)).toBe(true)
  })
})

describe('class constants: English is not a class list', () => {
  test('words and phrases pass', () => {
    for (const src of [
      "const a = 'Thin border around the ring'",
      "const a = 'Shows the text-only version'",
      '<Button aria-label="Show the shadow and outline">x</Button>',
      "const a = 'Underline the italic words'",
      "const a = 'thin border around the ring'",
      "const a = 'shows the text-only version'",
      '<Button aria-label="show the shadow and outline">x</Button>',
      "const a = 'a fixed border'",
    ]) expect(v(src, 'src/orders/x.tsx')).toEqual([])
  })
  test('class lists are caught', () => {
    expect(v("const a = 'rounded-2xl border-gray-200'", 'src/orders/x.ts')).toEqual(['rounded-2xl border-gray-200'])
    expect(v("const a = 'hover:bg-gray-100 text-sm'", 'src/orders/x.ts')).toEqual(['hover:bg-gray-100 text-sm'])
    expect(v("const a = '[&>p]:text-red-500 font-bold'", 'src/orders/x.ts')).toEqual(['[&>p]:text-red-500 font-bold'])
    expect(v("const a = 'shadow border'", 'src/orders/x.ts')).toEqual(['shadow border'])
    expect(v("const a = 'flex border'", 'src/orders/x.ts')).toEqual(['flex border'])
    expect(v("const a = 'data-[state=open]:bg-white group-hover/item:shadow-md'", 'src/orders/x.ts')).toEqual(['data-[state=open]:bg-white group-hover/item:shadow-md'])
    expect(v("const a = 'aria-[sort=ascending]:font-bold *:mb-2'", 'src/orders/x.ts')).toEqual(['aria-[sort=ascending]:font-bold *:mb-2'])
  })
  test('a style element and raw HTML are caught', () => {
    expect(v('<style>{`p { color: red }`}</style>')).toEqual(['<style'])
    expect(v('<div dangerouslySetInnerHTML={{ __html: html }} />')).toEqual(['dangerouslySetInnerHTML'])
    expect(v('<div style={{ width: 1 }} /><Styled />')).toEqual([])
  })
})

describe('email templates', () => {
  const markup = 'export const BODY = "<table><tr><td><style>p{}</style><button>Shop</button></td></tr></table>"'
  test('a *.email.ts file is HTML for mail clients: its markup is not scanned', () => {
    expect(EMAIL_TEMPLATE_SUFFIX).toBe('.email.ts')
    expect(findKitRuleViolations(markup, 'src/email-capture/welcomeEmail.email.ts')).toEqual([])
  })
  test('only that exact suffix: .email.tsx, a file named email.ts, or welcomeEmail.ts are scanned', () => {
    for (const file of ['src/email-capture/foo.email.tsx', 'src/email-capture/email.ts', 'src/email-capture/welcomeEmail.ts', 'src/email-capture/foo.email.ts.bak.ts']) {
      expect(findKitRuleViolations(markup, file).length).toBeGreaterThan(0)
    }
  })
  test('a template holds strings only: an import, a re-export, require, createElement, className or dangerouslySetInnerHTML is refused', () => {
    const file = 'src/email-capture/x.email.ts'
    const cases: [string, string][] = [
      ["import { render } from '@react-email/render'\nexport const A = 'x'", 'import'],
      ["import Thing from './thing'", 'import'],
      ["import './side-effect'", 'import'],
      ["import type { Day } from '@/kit/days'", 'import'],
      ["export const A = 1; import * as all from './all'", 'import'],
      ["export const load = () => import('./other')", 'import'],
      ["export const load = () => import ( './other' )", 'import'],
      ["export { welcome } from './other'", 're-export'],
      ["export * from './other'", 're-export'],
      ["export * as all from './other'", 're-export'],
      ["export type { Day } from '@/kit/days'", 're-export'],
      ["export const A = 1; export {\n  B,\n  C,\n} from \"./other\"", 're-export'],
      ["const render = require('@react-email/render')", 'require'],
      ["export const load = () => require ( './other' )", 'require'],
      ["export const A = createElement('div')", 'createElement'],
      ["export const A = React.createElement('div')", 'createElement'],
      ['export const A = { className: "x" }', 'className'],
      ['export const A = "<div className=\\"x\\">"', 'className'],
      ['export const A = { dangerouslySetInnerHTML: { __html: "x" } }', 'dangerouslySetInnerHTML'],
    ]
    for (const [source, token] of cases) {
      const found = findKitRuleViolations(source, file)
      expect(found, source).toHaveLength(1)
      expect(found[0]).toMatchObject({ file, found: `${token} in an email template`, why: 'email' })
    }
    expect(findKitRuleViolations("export const A = 'a'\nexport const B = createElement('p')", file)[0].line).toBe(2)
  })
  test('HTML for mail clients passes: class=, style=, <style>, a button, and the words import or important in prose', () => {
    const template = [
      '// An email template: strings only',
      'export const BODY = "<table class=\\"wrap\\"><tr><td style=\\"color:#333\\"><style>p{}</style><button>Shop</button></td></tr></table>"',
      "export const NOTE = 'An important note: we import walnut from Oregon.'",
      "export const FROM = 'Sent from the studio.'",
      "export const REQUIRED = 'Required: a name. We require nothing else.'",
      'export const META = "x".length',
    ].join('\n')
    expect(findKitRuleViolations(template, 'src/email-capture/x.email.ts')).toEqual([])
  })
  test('the welcome template as shipped passes', () => {
    const source = readFileSync(resolve('src/email-capture/welcomeEmail.email.ts'), 'utf8')
    expect(findKitRuleViolations(source, 'src/email-capture/welcomeEmail.email.ts')).toEqual([])
  })
  test('an email template under src/app is refused, markup or not', () => {
    expect(findKitRuleViolations('export const A = 1', 'src/app/api/x/welcome.email.ts')).toEqual([
      { file: 'src/app/api/x/welcome.email.ts', line: 1, found: 'an email template under src/app', why: 'email' },
    ])
  })
})
