import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { makeSendMail } from './send'

const KEY = 'fake-resend-key'
const TO = 'someone@squarage.test'
const MESSAGE = { to: TO, subject: 'Hello', html: '<p>Hi</p>', text: 'Hi', idempotencyKey: 'order-email/abc' }

function fake(result: Promise<unknown>) {
  const send = vi.fn(() => result)
  const mailer = vi.fn(() => ({ emails: { send } }) as never)
  return { send, mailer }
}

test('no key: nothing is built or sent, and it says so', async () => {
  const { send, mailer } = fake(Promise.resolve({}))
  expect(await makeSendMail({ env: { VERCEL_ENV: 'production' }, mailer })(MESSAGE)).toEqual({ kind: 'off' })
  expect(mailer).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

test('the guard comes before Resend: a held message never reaches the client', async () => {
  const { send, mailer } = fake(Promise.resolve({}))
  const result = await makeSendMail({ env: { RESEND_API_KEY: KEY, VERCEL_ENV: 'preview' }, mailer })(MESSAGE)
  expect(result.kind).toBe('held')
  expect(JSON.stringify(result)).not.toContain(TO)
  expect(mailer).not.toHaveBeenCalled()
  expect(send).not.toHaveBeenCalled()
})

test('sent: the id, the text, the idempotency key; a failure names no address', async () => {
  const ok = fake(Promise.resolve({ data: { id: 'r1' }, error: null }))
  expect(await makeSendMail({ env: { RESEND_API_KEY: KEY, VERCEL_ENV: 'preview', MAIL_ALLOWED_TO: TO }, mailer: ok.mailer })(MESSAGE)).toEqual({ kind: 'sent', id: 'r1' })
  const [payload, options] = ok.send.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>]
  expect(payload).toMatchObject({ to: TO, subject: 'Hello', html: '<p>Hi</p>', text: 'Hi', from: 'Squarage <hello@squarage.com>' })
  expect(options).toMatchObject({ idempotencyKey: 'order-email/abc' })

  const refused = fake(Promise.resolve({ data: null, error: { name: 'validation_error', message: `bad ${TO}` } }))
  const result = await makeSendMail({ env: { RESEND_API_KEY: KEY, VERCEL_ENV: 'production' }, mailer: refused.mailer })(MESSAGE)
  expect(result).toEqual({ kind: 'failed', reason: 'Resend refused it (validation_error)' })
  const broken = fake(Promise.reject(new Error(`ECONNRESET ${TO} ${KEY}`)))
  const thrown = await makeSendMail({ env: { RESEND_API_KEY: KEY, VERCEL_ENV: 'production' }, mailer: broken.mailer })(MESSAGE)
  expect(thrown).toEqual({ kind: 'failed', reason: 'The send failed.' })
})

test('no source file but src/mail/send.ts reaches the Resend client', () => {
  const root = join(__dirname, '..')
  const found: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (/\.[cm]?[jt]sx?$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        const source = readFileSync(path, 'utf8')
        if (/from\s+['"]resend['"]|require\(\s*['"]resend['"]|import\(\s*['"]resend['"]|new\s+Resend\b|\bemails\.send\b/.test(source)) found.push(relative(root, path).split(sep).join('/'))
      }
    }
  }
  walk(root)
  expect(found).toEqual(['mail/send.ts'])
})
