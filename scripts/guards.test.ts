import { checkGuards } from './guards'

const file = (path: string, source: string) => ({ path, source })
const IMPORT = "import { requireSectionForAction } from '@/auth/access'\n"

/** The problems for one file, as `line what`. */
const problems = (path: string, source: string) => checkGuards([file(path, source)]).problems.map((p) => `${p.line} ${p.what}`)
const passes = (path: string, source: string) => expect(problems(path, source)).toEqual([])
const fails = (path: string, source: string) => expect(problems(path, source)).not.toEqual([])

describe('what passes', () => {
  test('each exported action awaits the guard as its first statement, at top level or first inside try', () => {
    passes('src/orders/actions.ts', `'use server'\n${IMPORT}
export async function save(input: unknown) {
  const user = await requireSectionForAction('orders')
  return user
}
export async function remove(input: unknown) {
  try {
    await requireSectionForAction('orders')
    return 1
  } catch (error) {
    return 2
  }
}
export const rename = async (input: unknown) => {
  await requireSectionForAction('orders');
}
export const archive = async function (input: unknown) {
  const { id } = await requireSectionForAction('orders')
}
export default async function close() {
  await requireSectionForAction('orders')
}
export type Saved = { id: string }
`)
  })
  test('a try that is the last statement, or whose catch always exits, or with a finally that calls nothing', () => {
    passes('src/orders/actions.ts', `'use server'\n${IMPORT}export async function save(x = 1, { y = 'a' } = {}) {
  try {
    await requireSectionForAction('orders')
    await db.write()
  } catch (error) {
    console.error(error)
  }
}
export async function remove() {
  try {
    await requireSectionForAction('orders')
  } catch (error) {
    if (x) console.error(error)
    return failureOf(error)
  }
  await db.delete()
}
export async function archive() {
  try {
    await requireSectionForAction('orders')
  } catch (error) {
    throw error
  }
  await db.archive()
}
export async function close() {
  try {
    await requireSectionForAction('orders')
    await db.close()
  } finally {
    busy = false
  }
}
`)
  })
  test('a route handler beside config exports, and handlers handed on by name', () => {
    passes('src/app/api/orders/route.ts', `${IMPORT}
export const dynamic = 'force-dynamic'
export async function GET(request: Request) {
  try {
    await requireSectionForAction('orders')
    return Response.json(1)
  } catch (e) { throw e }
}
async function handler() {
  await requireSectionForAction('orders')
}
export { handler as POST, handler as PUT }
`)
  })
  test('an inline action that starts with the guard', () => {
    passes('src/app/(office)/orders/page.tsx', `${IMPORT}
export default function Page() {
  async function save() {
    'use server'
    await requireSectionForAction('orders')
  }
  return <p>Don&apos;t</p>
}`)
  })
  test('the exact public comment on line 1 opts a file out, and lists it', () => {
    const result = checkGuards([file('src/app/api/email-capture/public/subscribe/route.ts', '// public: the website popup calls it\nexport async function POST() {}')])
    expect(result).toEqual({ problems: [], publicFiles: [{ path: 'src/app/api/email-capture/public/subscribe/route.ts', reason: 'the website popup calls it' }] })
  })
  test("stage 5's two public routes are taken and listed, and a third unguarded route beside them still fails", () => {
    const result = checkGuards([
      file('src/app/pay/[token]/checkout/route.ts', "// public: the customer's Pay button; finds the order by its pay token itself\nexport async function POST() {}"),
      file('src/app/api/stripe/webhook/route.ts', '// public: Stripe calls it; it verifies the signature itself\nexport async function POST() {}'),
      file('src/app/pay/[token]/other/route.ts', 'export async function POST() {}'),
    ])
    expect(result.publicFiles.map((f) => f.path)).toEqual(['src/app/pay/[token]/checkout/route.ts', 'src/app/api/stripe/webhook/route.ts'])
    expect(result.problems).toEqual([{ path: 'src/app/pay/[token]/other/route.ts', line: 1, what: 'POST does not start with await requireSectionForAction' }])
  })
  test('the next-auth handler under src/app/api/auth/ is skipped', () => {
    passes('src/app/api/auth/[...nextauth]/route.ts', "import NextAuth from 'next-auth'\nconst handler = NextAuth({})\nexport { handler as GET, handler as POST }")
  })
  test('files with no directive and no route are not read', () => {
    passes('src/orders/queries.ts', 'export async function list() { return [] }')
    passes('src/orders/notes.ts', "// remember 'use server' here\nexport const a = 1")
    passes('src/orders/notes.ts', "export const a = 'use server please'")
    passes('src/orders/notes.ts', "export const a = 'use server'")
    passes('src/orders/notes.ts', "const labels = { 'use server': 1 }")
    passes('src/orders/notes.ts', "/*\n'use server'\n*/\nexport async function save() {}")
    passes('src/orders/notes.ts', "const a = `\n'use server'\n`\nexport async function save() {}")
  })
})

describe('what fails', () => {
  test('a server action file or an API route with no guard at all', () => {
    expect(problems('src/projects/actions.ts', "'use server'\nexport async function save() {}")).toEqual(['2 save does not start with await requireSectionForAction'])
    expect(problems('src/projects/actions.ts', '"use server";\nexport async function save() {}')).toEqual(['2 save does not start with await requireSectionForAction'])
    expect(problems('src/app/api/orders/route.ts', 'export async function GET() { return Response.json(1) }')).toEqual(['1 GET does not start with await requireSectionForAction'])
  })
  test('a directive followed by code or a comment on the same line', () => {
    fails('src/projects/actions.ts', "'use server'; export async function save() {}")
    fails('src/projects/actions.ts', "'use server' // the actions\nexport async function save() {}")
    fails('src/projects/actions.ts', "'use server' /* the actions */\nexport async function save() {}")
    fails('src/projects/actions.ts', "/* actions */ 'use server'\nexport async function save() {}")
    fails('src/projects/actions.ts', "'use strict'; 'use server'\nexport async function save() {}")
  })
  test('the guard named only in a comment or a string', () => {
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  // await requireSectionForAction('projects')\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  /* await requireSectionForAction('projects') */\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  const note = "await requireSectionForAction('projects')"\n}`)
  })
  test('the guard called without await, late, or out of reach', () => {
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  requireSectionForAction('projects')\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  await write()\n  await requireSectionForAction('projects')\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  if (x) await requireSectionForAction('projects')\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  const later = () => requireSectionForAction('projects')\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  try { await write(); await requireSectionForAction('projects') } catch {}\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  await requireSectionForAction(section)\n}`)
  })
  test('a try whose catch swallows the refusal, with code after it', () => {
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  try { await requireSectionForAction('home') } catch {}\n  await db.delete()\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  try {\n    await requireSectionForAction('home')\n  } catch (error) {\n    console.error(error)\n  }\n  await db.delete()\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  try {\n    await requireSectionForAction('home')\n  } catch (error) {\n    if (x) return null\n  }\n  await db.delete()\n}`)
  })
  test('a finally runs after a refusal, so it may not call anything', () => {
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  try {\n    await requireSectionForAction('home')\n  } finally {\n    await db.delete()\n  }\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  try {\n    await requireSectionForAction('home')\n  } catch (e) {\n    return failureOf(e)\n  } finally {\n    log()\n  }\n}`)
  })
  test('code in a parameter default runs before the guard', () => {
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save(x = await db.delete()) {\n  await requireSectionForAction('home')\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save({ id = wipe() }: { id?: string }) {\n  await requireSectionForAction('home')\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export const save = async (x = new Thing()) => {\n  await requireSectionForAction('home')\n}`)
    expect(problems('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save(x = await db.delete()) {\n  await requireSectionForAction('home')\n}`)).toEqual([
      '3 save runs code in its parameters before await requireSectionForAction',
    ])
  })

  test('one exported action guarded and another not', () => {
    expect(problems('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  await requireSectionForAction('projects')\n}\nexport async function remove() {\n  await db.delete()\n}`)).toEqual([
      '6 remove does not start with await requireSectionForAction',
    ])
  })
  test('an export the check cannot read is reported, not trusted', () => {
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export * from './more'`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export { save } from './more'`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}import { save } from './more'\nexport { save }`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export const save = withLog(async () => {\n  await requireSectionForAction('projects')\n})`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export default save`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}async function save() {}\nexport default save`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}async function save() {}\nexport { save as rename }`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export const { save } = actions`)
  })
  test('a guard that is not the real one', () => {
    fails('src/projects/actions.ts', "'use server'\nexport async function save() {\n  await requireSectionForAction('projects')\n}")
    fails('src/projects/actions.ts', "'use server'\nimport { requireSectionForAction } from './fake'\nexport async function save() {\n  await requireSectionForAction('projects')\n}")
    fails('src/projects/actions.ts', "'use server'\nimport { refusal as requireSectionForAction } from '@/auth/access'\nexport async function save() {\n  await requireSectionForAction('projects')\n}")
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save(requireSectionForAction: (s: string) => void) {\n  await requireSectionForAction('projects')\n}`)
    fails('src/projects/actions.ts', `'use server'\n${IMPORT}export async function save() {\n  const requireSectionForAction = async (s: string) => {}\n  await requireSectionForAction('projects')\n}`)
  })
  test('a function-level directive in a function with no guard', () => {
    expect(problems('src/app/(office)/orders/page.tsx', `${IMPORT}export default function Page() {\n  async function save() {\n    'use server'\n    await db.delete()\n  }\n  return null\n}`)).toEqual([
      '3 save does not start with await requireSectionForAction',
    ])
    fails('src/orders/Form.tsx', `${IMPORT}export function F() {\n  const save = async () => {\n    'use server'; await db.delete()\n  }\n}`)
    fails('src/orders/Form.tsx', `${IMPORT}export function F() {\n  const save = async () => {\n    'use server'\n  }\n}`)
  })
  test('a route file anywhere under src/app, api or not, .ts or .js', () => {
    fails('src/app/(office)/orders/export/route.ts', 'export async function GET() { return new Response("x") }')
    fails('src/app/feed/route.js', 'export async function GET() { return new Response("x") }')
    fails('src/app/route.ts', 'export async function GET() { return new Response("x") }')
    fails('src/app/api/authors/route.ts', 'export async function GET() {}')
  })
  test('each handler of a route file is checked on its own', () => {
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
      expect(problems('src/app/api/orders/route.ts', `${IMPORT}export async function POST() {\n  await requireSectionForAction('orders')\n}\nexport async function ${method}() {}`)).toEqual(
        method === 'POST' ? ['5 POST does not start with await requireSectionForAction'] : [`5 ${method} does not start with await requireSectionForAction`],
      )
    }
    fails('src/app/api/orders/route.ts', `${IMPORT}export const DELETE = async () => new Response(null)`)
    fails('src/app/api/orders/route.ts', `${IMPORT}const open = async () => new Response(null)\nexport { open as GET }`)
    fails('src/app/api/orders/route.ts', `${IMPORT}export * from './handlers'`)
    fails('src/app/api/orders/route.ts', `${IMPORT}export { GET } from './handlers'`)
    fails('src/app/api/orders/route.ts', `${IMPORT}export const { GET, POST } = handlers`)
  })
  test('the opt-out must be exact and on line 1', () => {
    for (const source of [
      'import x from "y"\n// public: Stripe calls it\nexport async function POST() {}',
      '// public:\nexport async function POST() {}',
      '//public: no space\nexport async function POST() {}',
      '/* public: block comment */\nexport async function POST() {}',
    ]) fails('src/app/api/stripe/route.ts', source)
  })
  test('a Pages Router API file is reported: this app has none', () => {
    fails('src/pages/api/orders.ts', 'export default function handler() {}')
  })
})
