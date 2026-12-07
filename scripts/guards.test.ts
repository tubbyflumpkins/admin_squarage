import { checkGuards, needsGuard } from './guards'

const file = (path: string, source: string) => ({ path, source })

test('a server action file or an API route must call requireSectionForAction', () => {
  expect(needsGuard(file('src/orders/actions.ts', "'use server'\nexport async function save() {}"))).toBe(true)
  expect(needsGuard(file('src/orders/actions.ts', '"use server";\nexport async function save() {}'))).toBe(true)
  expect(needsGuard(file('src/app/api/orders/route.ts', 'export async function GET() {}'))).toBe(true)
  expect(needsGuard(file('src/orders/queries.ts', 'export function list() {}'))).toBe(false)
  expect(needsGuard(file('src/app/(office)/orders/page.tsx', 'export default function Page() {}'))).toBe(false)
})

test('a directive inside a function counts too; the words in a comment or a longer string do not', () => {
  expect(needsGuard(file('src/orders/Form.tsx', "export function F() {\n  async function save() {\n    'use server'\n  }\n}"))).toBe(true)
  expect(needsGuard(file('src/orders/notes.ts', "// remember 'use server' here\nexport const a = 1"))).toBe(false)
  expect(needsGuard(file('src/orders/notes.ts', "export const a = 'use server please'"))).toBe(false)
})

test('the next-auth handler is not checked, a route anywhere else under api is', () => {
  expect(needsGuard(file('src/app/api/auth/[...nextauth]/route.ts', 'export { handler as GET }'))).toBe(false)
  expect(needsGuard(file('src/app/api/authors/route.ts', 'export async function GET() {}'))).toBe(true)
  expect(needsGuard(file('src/app/api/route.ts', 'export async function GET() {}'))).toBe(true)
})

test('a guarded file passes, an unguarded one is reported', () => {
  const result = checkGuards([
    file('src/orders/actions.ts', "'use server'\nexport async function save() { await requireSectionForAction('orders') }"),
    file('src/projects/actions.ts', "'use server'\nexport async function save() {}"),
    file('src/app/api/orders/route.ts', 'export async function GET() { return Response.json(1) }'),
    file('src/orders/queries.ts', 'export function list() {}'),
  ])
  expect(result.missing).toEqual(['src/projects/actions.ts', 'src/app/api/orders/route.ts'])
  expect(result.publicFiles).toEqual([])
})

test('a file opts out only with the exact comment on its first line, and is listed as public', () => {
  const result = checkGuards([
    file('src/app/api/email-capture/public/subscribe/route.ts', '// public: the website popup calls it\nexport async function POST() {}'),
    file('src/app/api/stripe/route.ts', 'import x from "y"\n// public: Stripe calls it\nexport async function POST() {}'),
    file('src/app/api/a/route.ts', '// public:\nexport async function POST() {}'),
    file('src/app/api/b/route.ts', '//public: no space\nexport async function POST() {}'),
    file('src/app/api/c/route.ts', '/* public: block comment */\nexport async function POST() {}'),
  ])
  expect(result.publicFiles).toEqual([{ path: 'src/app/api/email-capture/public/subscribe/route.ts', reason: 'the website popup calls it' }])
  expect(result.missing).toEqual(['src/app/api/stripe/route.ts', 'src/app/api/a/route.ts', 'src/app/api/b/route.ts', 'src/app/api/c/route.ts'])
})
