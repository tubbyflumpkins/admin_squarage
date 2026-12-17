// @vitest-environment node
import { E2E_FAKE_SHIPPO, E2E_NO_PUBLISHABLE_PORT, keylessServerEnv, mainServerEnv } from './e2eEnv'

// The environments the run's servers are started with (scripts/e2e-server.ts builds them with these two functions):
// none holds a mail key or an allowed address, every one reaches the fake Shippo, whatever the machine's own settings hold.

const machine = { RESEND_API_KEY: 're_machine_key', MAIL_ALLOWED_TO: 'someone@example.test', STUDIO_TEXT_NUMBER: '2125550199', SHIPPO_API_KEY: 'shippo_live_machine', SHIPPO_API_BASE: 'https://api.shippo.example', PATH: '/bin', NODE_ENV: 'test' } as NodeJS.ProcessEnv
const main = mainServerEnv(machine, 'postgres://tests.invalid/db', '.next-e2e', 3101)
const keyless = keylessServerEnv(main, E2E_NO_PUBLISHABLE_PORT)

test.each([['the main server', main], ['the second server', keyless]])('%s: no mail key, no allowed address, the fake Shippo, whatever the machine holds', (_, env) => {
  expect(env.RESEND_API_KEY).toBe('')
  expect(env.MAIL_ALLOWED_TO).toBe('')
  expect(env.STUDIO_TEXT_NUMBER).toBe('3105550100')
  expect(env.SHIPPO_API_BASE).toBe(E2E_FAKE_SHIPPO)
  expect(env.SHIPPO_API_KEY).toMatch(/^shippo_test_/)
  expect(env.PATH).toBe('/bin')
})

test('each is at its own port and the tests\' database', () => {
  expect(main.NEXTAUTH_URL).toBe('http://127.0.0.1:3101')
  expect(keyless.NEXTAUTH_URL).toBe(`http://127.0.0.1:${E2E_NO_PUBLISHABLE_PORT}`)
  expect(keyless.DATABASE_URL).toBe('postgres://tests.invalid/db')
  expect(keyless.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY).toBe('')
})
