import { e2eDatabaseLabel } from './e2eDatabase'

const url = (host: string) => `postgresql://someone:secret@${host}/db?sslmode=require`

test('an allowed host gives its first label, -pooler dropped', () => {
  expect(e2eDatabaseLabel(url('ep-copy-123-pooler.example.aws.neon.tech'), 'ep-copy-123')).toBe('ep-copy-123')
  expect(e2eDatabaseLabel(url('ep-copy-123.example.aws.neon.tech'), 'ep-copy-123')).toBe('ep-copy-123')
})

test('only the whole label: one that merely starts with the allowed value is refused', () => {
  for (const allowed of ['ep-copy', 'ep-copy-12', 'ep', 'EP-COPY-123', 'ep-copy-123-pooler']) {
    expect(() => e2eDatabaseLabel(url('ep-copy-123.example.aws.neon.tech'), allowed), allowed).toThrow(/not the one E2E_ALLOWED_DB_HOST allows/)
  }
})

test('another host is refused, naming its label and never the address', () => {
  const error = (() => {
    try {
      e2eDatabaseLabel(url('ep-live-9.example.aws.neon.tech'), 'ep-copy')
    } catch (e) {
      return e as Error
    }
  })()
  expect(error?.message).toContain('ep-live-9')
  expect(error?.message).not.toMatch(/secret|someone|neon\.tech|postgresql/)
})

test('no allowed host set refuses', () => {
  expect(() => e2eDatabaseLabel(url('ep-copy-123.example.aws.neon.tech'), undefined)).toThrow(/E2E_ALLOWED_DB_HOST/)
  expect(() => e2eDatabaseLabel(url('ep-copy-123.example.aws.neon.tech'), '')).toThrow(/E2E_ALLOWED_DB_HOST/)
})

test('a missing or unreadable address refuses without printing it', () => {
  expect(() => e2eDatabaseLabel(undefined, 'ep-copy')).toThrow(/DATABASE_URL/)
  expect(() => e2eDatabaseLabel('not a url secret', 'ep-copy')).toThrow(/DATABASE_URL/)
  expect(() => e2eDatabaseLabel('not a url secret', 'ep-copy')).not.toThrow(/secret/)
})
