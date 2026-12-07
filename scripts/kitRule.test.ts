import { EXEMPT, findKitRuleViolations, isLayoutClass } from './kitRule'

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
