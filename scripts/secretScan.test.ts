// @vitest-environment node
import { E2E_STRIPE_ENV, E2E_STRIPE_KEY, E2E_WEBHOOK_SECRET } from './e2eEnv'
import { secretLines, secretScan } from './secretScan'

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
  expect(found).toEqual([{ path: 'leaky.ts', line: 2 }])
  expect(JSON.stringify(found)).not.toContain(rest)
})

test('this repo, tracked and staged: no file holds a value that looks like a Stripe secret', async () => {
  const { repoFindings } = await import('./secretScan')
  expect(repoFindings()).toEqual([])
})
