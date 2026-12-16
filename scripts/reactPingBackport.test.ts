import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import nextConfig from '../next.config'

const require = createRequire(import.meta.url)
const { backportPing, refuseTurbopack } = require('./reactPingBackport.cjs') as {
  backportPing: (source: string) => { source: string; backported: boolean }
  refuseTurbopack: (env: Record<string, string | undefined>) => void
}

// What to delete once the React Next ships has the fix (this test then goes red, saying so)
const REMOVE_THE_BACKPORT = [
  'The React that Next ships now records a ping that lands mid-render: the backport is no longer needed. Delete:',
  'scripts/reactPingBackport.cjs (the loader and refuseTurbopack), its webpack rule and the refuseTurbopack call in next.config.ts,',
  'scripts/reactPingBackport.test.ts, scripts/reactPingMinimal.cjs,',
  "the e2e check 'the served React records a ping that lands mid-render' in tests/e2e/shell.spec.ts,",
  "and the backport paragraph in .claude/skills/architecture/SKILL.md.",
].join(' ')

/** Every copy of React's reconciler that Next carries for the App Router's browser bundle. */
const compiled = resolve('node_modules/next/dist/compiled')
const carried = ['react-dom', 'react-dom-experimental'].flatMap((channel) => {
  const dir = join(compiled, channel, 'cjs')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => /^react-dom-(client|profiling|unstable_testing)\./.test(name) && name.endsWith('.js'))
    .map((name) => join(dir, name))
})
const shipped = join(compiled, 'react-dom/cjs/react-dom-client.production.js')
const drops = /&&\s*prepareFreshStack\(root, 0\)/
const records = /\? prepareFreshStack\(root, 0\)\s*: \(workInProgressRootPingedLanes \|= pingedLanes\)\s*: \(workInProgressRootPingedLanes \|= pingedLanes\)/

test('Next carries the reconciler the App Router ships', () => {
  expect(carried).toContain(shipped)
})

test.each(carried)('%s comes out recording a ping that lands mid-render', (file) => {
  const before = readFileSync(file, 'utf8')
  const { source, backported } = backportPing(before)
  expect(source).toMatch(records)
  expect(source).not.toMatch(drops)
  // Line for line the same file, so stack traces and source maps still point at the right lines
  expect(source.split('\n').length).toBe(before.split('\n').length)
  if (!backported) expect(source).toBe(before)
})

test('a React that already has the fix passes through untouched', () => {
  // The react-dom in node_modules (the Pages Router's and the tests') is 19.3, which has it
  const fixed = readFileSync(resolve('node_modules/react-dom/cjs/react-dom-client.production.js'), 'utf8')
  expect(backportPing(fixed)).toEqual({ source: fixed, backported: false })
})

test('a reconciler it cannot read stops the build, naming what to do', () => {
  expect(() => backportPing('function pingSuspendedRoot(root, wakeable, pingedLanes) { ensureRootIsScheduled(root) }')).toThrow(/reactPingBackport/)
})

test('next.config sends every carried copy through the loader, and nothing else', () => {
  const config = { module: { rules: [] as { test: RegExp; loader: string; enforce?: string }[] } }
  const built = nextConfig.webpack!(config, {} as never) as typeof config
  expect(built).toBe(config)
  const rule = config.module.rules.find((r) => r.loader === resolve('scripts/reactPingBackport.cjs'))
  expect(rule).toBeDefined()
  expect(rule!.enforce).toBe('pre')
  for (const file of carried) expect(file).toMatch(rule!.test)
  expect(carried.map((file) => file.replaceAll('/', '\\')).every((file) => rule!.test.test(file))).toBe(true)
  expect(resolve('node_modules/react-dom/cjs/react-dom-client.production.js')).not.toMatch(rule!.test)
  expect(join(compiled, 'react-dom/cjs/react-dom.production.js')).not.toMatch(rule!.test)
})

test('a Turbopack build or dev server is refused: it ignores the webpack rule and would ship the defect', () => {
  expect(() => refuseTurbopack({ TURBOPACK: '1' })).toThrow(/Turbopack.*reactPingBackport/s)
  expect(() => refuseTurbopack({ TURBOPACK: 'auto' })).toThrow(/Turbopack/)
  expect(() => refuseTurbopack({})).not.toThrow()
  expect(() => refuseTurbopack({ TURBOPACK: '' })).not.toThrow()
})

/**
 * The stuck update itself, with no Next and no network (scripts/reactPingMinimal.cjs): a transition puts a lazy
 * node inside an already-shown Suspense boundary, and the node's data arrives while React has yielded.
 */
describe('the minimal pattern, on the React the App Router ships', () => {
  const run = (variant: 'shipped' | 'backported') => {
    const result = spawnSync(process.execPath, [resolve('scripts/reactPingMinimal.cjs'), variant], { encoding: 'utf8' })
    if (result.status !== 0) throw new Error(`reactPingMinimal.cjs ${variant} failed: ${result.stderr}`)
    return JSON.parse(result.stdout) as { react: string; committed: boolean; shownAfterAnotherUpdate: string }
  }
  test('as shipped, the transition never commits until some other update comes along (the backport is still needed)', () => {
    expect(backportPing(readFileSync(shipped, 'utf8')).backported, REMOVE_THE_BACKPORT).toBe(true)
    const result = run('shipped')
    expect(result.committed, REMOVE_THE_BACKPORT).toBe(false)
    expect(result.shownAfterAnotherUpdate).toBe('new')
  }, 30_000)

  // Each starts a Node of its own: under a loaded machine that can pass vitest's 5s default
  test('through the loader, it commits on its own', () => {
    expect(run('backported')).toMatchObject({ committed: true, shownAfterAnotherUpdate: 'new' })
  }, 30_000)
})
