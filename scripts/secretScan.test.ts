// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { E2E_STRIPE_ENV, E2E_STRIPE_KEY, E2E_WEBHOOK_SECRET } from './e2eEnv'
import { secretLines, secretScan, secretsIn } from './secretScan'

// Every value that looks like a Stripe secret is built here from its prefix and the rest, so this file holds none.
const rest = 'AbCdEfGh12345678'
const looksReal = ['sk_' + 'live_' + rest, 'sk_' + 'test_' + rest, 'rk_' + 'live_' + rest, 'rk_' + 'test_' + rest, 'whsec_' + rest]

test('each kind of Stripe secret, 16 or more letters or digits after its prefix, is found on its line', () => {
  for (const value of looksReal) {
    expect(secretLines(`first line\nconst key = '${value}'\nlast`)).toEqual([2])
  }
  expect(secretLines(['whsec_' + rest, 'ok', 'x sk_' + 'live_' + rest + 'Zz'].join('\n'))).toEqual([1, 3])
})

test('shorter, cut by punctuation, a prefix alone, or a publishable key: not a secret', () => {
  for (const text of ['sk_' + 'test_' + 'short1234', 'whsec_' + 'unit_webhook_invented', 'whsec_' + '…', "'sk_' + 'test_' + 'e2eInventedNotARealKey'", 'pk_' + 'live_' + rest, '`whsec_`', 'whsec_[A-Za-z0-9]{16,}']) {
    expect(secretLines(text)).toEqual([])
  }
})

test('a prefix inside a longer word is not one: task_test_… or disk_live_… is no secret; at a word\'s start it still is', () => {
  for (const text of ['const task_' + 'test_' + rest + ' = 1', 'disk_' + 'live_' + rest, 'brisk_' + 'test_' + rest, 'nowhsec_' + rest]) {
    expect(secretLines(text), text).toEqual([])
  }
  for (const text of ['key=' + 'sk_' + 'test_' + rest, '"' + 'rk_' + 'live_' + rest + '"', '(' + 'whsec_' + rest + ')', 'sk_' + 'live_' + rest]) {
    expect(secretLines(text), text).toEqual([1])
  }
})

// The final review's M4: the two secrets that have escaped once were a Shippo key and a Meta token, and neither shape was scanned.
// Every value below is invented and built from pieces, so this file holds nothing the scan finds.
const hex = 'a1b2c3d4e5f60718293a4b5c6d7e8f90'
const long = 'ZAbCdEfGhIjKlMnOpQrStUvWxYz0123456789'.repeat(3)
const otherKinds: [string, string][] = [
  ['Shippo key', 'shippo_' + 'live_' + hex],
  ['Shippo key', 'shippo_' + 'test_' + hex],
  ['Resend key', 're_' + 'AbCdEfGh' + '_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8'],
  ['Resend key', 're_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8'],
  ['photo store token', 'vercel_' + 'blob_rw_' + 'StoreId0123' + '_' + rest + rest],
  ['Shopify token', 'shp' + 'at_' + hex],
  ['Shopify token', 'shp' + 'ss_' + hex],
  ['Meta token', 'EAA' + long],
  ['connection string with a password', 'postgres' + 'ql://' + 'someone' + ':' + 'npg_' + rest + '@' + 'ep-invented.example.invalid/db'],
  ['connection string with a password', 'postgres' + '://' + 'someone' + ':' + rest + '@' + 'localhost:5432/db?sslmode=require'],
  ['connection string with a password', 'redis' + 's://' + 'default' + ':' + rest + '@' + 'cache.example.invalid:6379'],
]

test('the other secrets this app holds are found too, each named by its kind: Shippo, Resend, the photo store, Shopify, Meta, a connection string with a password', () => {
  for (const [kind, value] of otherKinds) {
    expect(secretsIn(`first\nvalue: "${value}"\nlast`), kind).toEqual([{ line: 2, kind }])
    expect(secretLines(`x=${value}`), kind).toEqual([1])
  }
  expect(secretsIn('const key = ' + looksReal[0])).toEqual([{ line: 1, kind: 'Stripe secret' }])
})

test('what is not one of them: a prefix alone or a short invented value, a prefix inside a longer word, a placeholder for a password, an address with a port and no password', () => {
  const not = [
    'shippo_' + 'live_' + 'fakekey123',
    'shippo_' + 'test_',
    'myshippo_' + 'live_' + hex,
    're_' + 'export',
    're_' + 'used_for_a_name_with_words',
    'pre_' + 'AbCdEfGh' + '_' + 'Z9y8X7w6V5u4T3s2R1q0P9o8',
    'vercel_' + 'blob_rw_' + '…',
    'shp' + 'at_' + 'short1',
    'EAA' + 'short',
    'xEAA' + long,
    'postgres' + '://' + 'user' + ':' + '<password>' + '@host/db',
    'postgres' + '://' + 'user' + ':' + '${PASSWORD}' + '@host/db',
    'postgres' + '://' + 'user' + ':' + '…' + '@host/db',
    'postgres' + '://' + 'u' + ':' + 'p' + '@ep-invented.example.invalid/db',
    'postgres' + '://' + 'host.example.invalid:5432/db',
    'http://127.0.0.1:3102/checkout@' + rest,
    'https://www.example.invalid/a:b' + rest + '@c',
  ]
  for (const text of not) expect(secretsIn(text), text).toEqual([])
})

test("the run's invented values are what they were: built from their prefix in one place", () => {
  expect(E2E_STRIPE_KEY).toBe('sk_' + 'test_' + 'e2eInventedNotARealKey')
  expect(E2E_WEBHOOK_SECRET).toBe('whsec_' + 'e2eInventedNotARealSigningSecret')
  expect(E2E_STRIPE_ENV).toMatchObject({ STRIPE_SECRET_KEY: E2E_STRIPE_KEY, STRIPE_WEBHOOK_SECRET: E2E_WEBHOOK_SECRET })
})

test('the scan names the file and the line, never the value; a binary file is passed over', () => {
  const files = new Map<string, string>([
    ['clean.ts', 'nothing here'],
    ['leaky.ts', `a\nconst secret = '${looksReal[4]}'`],
    ['image.png', `\u0000${looksReal[0]}`],
  ])
  const found = secretScan([...files.keys()], (path) => files.get(path) ?? null)
  expect(found).toEqual([{ path: 'leaky.ts', line: 2, kind: 'Stripe secret' }])
  expect(JSON.stringify(found)).not.toContain(rest)
})

test('this repo, tracked and staged: no file holds a value that looks like a secret of any of these kinds', async () => {
  const { repoFindings } = await import('./secretScan')
  expect(repoFindings()).toEqual([])
})

// The final review's M10: only `.env*.local` was ignored, so a plain `.env` or a `vercel env pull .env.production`
// could be committed. The scan reads tracked files only, so what must never be tracked has to be ignored by name.
test('git ignores every settings file by name (.env, .env.production, .env.local, a pulled copy), and not an example file of names only', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const ignored = (name: string) => spawnSync('git', ['check-ignore', '-q', '--no-index', name], { cwd: root }).status === 0
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local', '.env.development', '.env.vercel', '.env.backup']) expect(ignored(name), name).toBe(true)
  expect(ignored('.env.example')).toBe(false)
})
