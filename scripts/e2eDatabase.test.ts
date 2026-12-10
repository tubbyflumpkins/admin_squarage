import { e2eDatabaseUrl } from './e2eDatabase'
import { RunnerError } from './migrations'

const url = (host: string) => `postgresql://someone:secret@${host}/db?sslmode=require`
const TESTS = url('ep-tests-456-pooler.example.aws.neon.tech')
const COPY = url('ep-copy-123-pooler.example.aws.neon.tech')
const env = (over: Record<string, string | undefined> = {}) => ({
  E2E_DATABASE_URL: TESTS,
  E2E_ALLOWED_DB_HOST: 'ep-tests-456',
  DATABASE_URL: COPY,
  ...over,
})

/** The refusal's message, or a failure if it did not refuse with a RunnerError. */
function refusal(input: ReturnType<typeof env>): string {
  try {
    e2eDatabaseUrl(input)
  } catch (error) {
    expect(error).toBeInstanceOf(RunnerError)
    return (error as Error).message
  }
  throw new Error('did not refuse')
}

test('the allowed tests database, apart from the copy, is the one given', () => {
  expect(e2eDatabaseUrl(env())).toBe(TESTS)
  // -pooler is dropped before the label is compared
  expect(e2eDatabaseUrl(env({ E2E_DATABASE_URL: url('ep-tests-456.example.aws.neon.tech') }))).toBe(url('ep-tests-456.example.aws.neon.tech'))
})

test('no tests database is refused', () => {
  expect(refusal(env({ E2E_DATABASE_URL: undefined }))).toBe('E2E_DATABASE_URL is missing or cannot be read. Refusing.')
  expect(refusal(env({ E2E_DATABASE_URL: '' }))).toBe('E2E_DATABASE_URL is missing or cannot be read. Refusing.')
  expect(refusal(env({ E2E_DATABASE_URL: 'not a url secret' }))).toBe('E2E_DATABASE_URL is missing or cannot be read. Refusing.')
})

test('no allowed label is refused', () => {
  expect(refusal(env({ E2E_ALLOWED_DB_HOST: undefined }))).toBe('E2E_ALLOWED_DB_HOST is not set. Refusing.')
  expect(refusal(env({ E2E_ALLOWED_DB_HOST: '' }))).toBe('E2E_ALLOWED_DB_HOST is not set. Refusing.')
})

test('another database than the allowed one is refused, naming its label and never the address', () => {
  const message = refusal(env({ E2E_DATABASE_URL: url('ep-live-9.example.aws.neon.tech') }))
  expect(message).toBe("The tests' database ep-live-9 is not the one E2E_ALLOWED_DB_HOST allows. Refusing.")
  expect(message).not.toMatch(/secret|someone|neon\.tech|postgresql/)
})

test('only the whole label: a prefix of the allowed label, or another case, is refused', () => {
  for (const allowed of ['ep-tests', 'ep-tests-45', 'ep', 'EP-TESTS-456', 'ep-tests-456-pooler']) {
    expect(refusal(env({ E2E_ALLOWED_DB_HOST: allowed })), allowed).toBe("The tests' database ep-tests-456 is not the one E2E_ALLOWED_DB_HOST allows. Refusing.")
  }
})

test('the copy cannot be the tests database: equal labels are refused', () => {
  const sameAsCopy = env({ E2E_DATABASE_URL: url('ep-copy-123.example.aws.neon.tech'), E2E_ALLOWED_DB_HOST: 'ep-copy-123' })
  expect(refusal(sameAsCopy)).toBe("The tests' database is the copy. Refusing.")
})

test('without a readable copy address the two cannot be told apart, so it refuses', () => {
  const expected = 'DATABASE_URL is missing or cannot be read, so the tests database cannot be told from the copy. Refusing.'
  expect(refusal(env({ DATABASE_URL: undefined }))).toBe(expected)
  expect(refusal(env({ DATABASE_URL: 'not a url secret' }))).toBe(expected)
})
