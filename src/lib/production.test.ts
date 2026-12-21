import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { expect, test } from 'vitest'
import { isMailProduction } from '@/mail/guard'
import { isProduction } from './production'

const VALUES = [undefined, '', 'production', 'preview', 'development', 'test', 'Production', ' production']

test('production is VERCEL_ENV and NODE_ENV both exactly "production", and nothing else', () => {
  expect(isProduction({ VERCEL_ENV: 'production', NODE_ENV: 'production' })).toBe(true)
  for (const VERCEL_ENV of VALUES) {
    for (const NODE_ENV of VALUES) {
      expect(isProduction({ VERCEL_ENV, NODE_ENV }), `${VERCEL_ENV} / ${NODE_ENV}`).toBe(VERCEL_ENV === 'production' && NODE_ENV === 'production')
    }
  }
  expect(isProduction({})).toBe(false)
})

test('a settings file pulled from Production under `next dev`, or a script with only one of the two, is never production', () => {
  expect(isProduction({ VERCEL_ENV: 'production', NODE_ENV: 'development' })).toBe(false)
  expect(isProduction({ VERCEL_ENV: 'production' })).toBe(false)
  expect(isProduction({ NODE_ENV: 'production' })).toBe(false)
})

test("it is the mail guard's own test, value for value (the mail guard keeps its own body)", () => {
  for (const VERCEL_ENV of VALUES) for (const NODE_ENV of VALUES) expect(isProduction({ VERCEL_ENV, NODE_ENV })).toBe(isMailProduction({ VERCEL_ENV, NODE_ENV }))
})

// The final review's I1: one place decides. A second reader of VERCEL_ENV is a second rule waiting to differ
test('no other file of the app or its scripts reads VERCEL_ENV: only this test and the mail guard', () => {
  const root = join(__dirname, '..', '..')
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => (statSync(join(dir, name)).isDirectory() ? walk(join(dir, name)) : [join(dir, name)]))
  const readers = [...walk(join(root, 'src')), ...walk(join(root, 'scripts'))]
    .filter((file) => /\.(ts|tsx|mjs|cjs)$/.test(file) && !/\.test\.tsx?$/.test(file))
    .filter((file) => /(\.|\[['"])VERCEL_ENV\b/.test(readFileSync(file, 'utf8')))
    .map((file) => relative(root, file))
    .sort()
  expect(readers).toEqual(['src/lib/production.ts', 'src/mail/guard.ts'])
})
