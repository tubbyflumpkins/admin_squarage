import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import nextConfig from '../next.config'

const require = createRequire(import.meta.url)
const { backportPing } = require('./reactPingBackport.cjs') as { backportPing: (source: string) => { source: string; backported: boolean } }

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
  const needsIt = backportPing(readFileSync(shipped, 'utf8')).backported

  test('as shipped, the transition never commits until some other update comes along', () => {
    const result = run('shipped')
    // When a Next upgrade brings a React with the fix, this turns true: remove the backport then
    expect(result.committed).toBe(!needsIt)
    expect(result.shownAfterAnotherUpdate).toBe('new')
  })

  test('through the loader, it commits on its own', () => {
    expect(run('backported')).toMatchObject({ committed: true, shownAfterAnotherUpdate: 'new' })
  })
})
