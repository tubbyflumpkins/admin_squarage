// @vitest-environment node
import { readFileSync } from 'node:fs'
import { E2E_BACKUP_ENV, E2E_SHIPPO_ENV, E2E_STORE_ENV } from './e2eEnv'

// The run's servers (scripts/e2e-server.ts): none holds a mail key or an allowed address, and every one reaches the fake Shippo.

const source = readFileSync(new URL('./e2e-server.ts', import.meta.url), 'utf8')

test('the run has no mail key and no allowed address, and the fake Shippo\'s key and address', () => {
  expect(E2E_STORE_ENV.RESEND_API_KEY).toBe('')
  expect(E2E_STORE_ENV.MAIL_ALLOWED_TO).toBe('')
  expect(E2E_SHIPPO_ENV.SHIPPO_API_BASE).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  expect(E2E_SHIPPO_ENV.SHIPPO_API_KEY).toMatch(/^shippo_test_/)
})

test('the one environment every server is started with holds both, and the second server\'s overrides touch neither', () => {
  const base = source.split('\n').find((line) => line.startsWith('const env = '))!
  expect(base).toContain('...E2E_STORE_ENV')
  expect(base).toContain('...E2E_SHIPPO_ENV')
  // every server is started from `env`; the second adds E2E_BACKUP_ENV, which names neither the mail nor the Shippo variables
  expect((source.match(/env: \{ \.\.\.env/g) ?? []).length + (source.match(/\benv,/g) ?? []).length).toBeGreaterThanOrEqual(2)
  expect(Object.keys(E2E_BACKUP_ENV).filter((key) => /RESEND|MAIL|SHIPPO/.test(key))).toEqual([])
})
