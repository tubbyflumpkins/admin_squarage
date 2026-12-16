import { RunnerError, changedMigrations, checksumOf, databaseLabel, pendingMigrations, requireHostForApply, safeErrorLine } from './migrations'

test('pending files come in name order', () => {
  expect(pendingMigrations(['0003_c.sql', '0001_a.sql', '0002_b_more.sql'], [])).toEqual(['0001_a.sql', '0002_b_more.sql', '0003_c.sql'])
})

test('a file already applied is skipped', () => {
  expect(pendingMigrations(['0001_a.sql', '0002_b.sql'], ['0001_a.sql'])).toEqual(['0002_b.sql'])
  expect(pendingMigrations(['0001_a.sql'], ['0001_a.sql'])).toEqual([])
})

test('an applied name with no file is ignored', () => {
  expect(pendingMigrations(['0002_b.sql'], ['0001_gone.sql'])).toEqual(['0002_b.sql'])
})

test('a name that is not NNNN_words.sql is refused', () => {
  for (const bad of ['1_a.sql', '0001-a.sql', '0001_a.txt', '0001_.sql', 'README.md', '0001_A.sql', '0001_a b.sql', '00001_a.sql']) {
    expect(() => pendingMigrations([bad], [])).toThrow(bad)
  }
})

test('the database label is the host first label, -pooler dropped, nothing else of the address', () => {
  expect(databaseLabel('postgresql://u:secret@ep-one-two-123-pooler.region.aws.neon.tech/db?sslmode=require')).toBe('ep-one-two-123')
  expect(databaseLabel('postgres://u:p@ep-x.example.com/db')).toBe('ep-x')
})

test('a missing or unreadable address is refused without echoing it', () => {
  expect(() => databaseLabel(undefined)).toThrow('DATABASE_URL')
  expect(() => databaseLabel('not a url secret')).toThrow('DATABASE_URL')
  expect(() => databaseLabel('not a url secret')).not.toThrow('secret')
})

test('two files with the same number are refused', () => {
  expect(() => pendingMigrations(['0001_a.sql', '0002_a.sql', '0002_b.sql'], [])).toThrow('0002_a.sql, 0002_b.sql')
  expect(() => pendingMigrations(['0002_a.sql', '0002_b.sql'], ['0002_a.sql'])).toThrow('0002')
})

test('the runner own errors print as they are', () => {
  expect(safeErrorLine(new RunnerError('Not a migration name: x'), 'Failed.')).toBe('Not a migration name: x')
  expect(() => databaseLabel(undefined)).toThrow(RunnerError)
  expect(() => pendingMigrations(['bad'], [])).toThrow(RunnerError)
})

test('any other error prints as the fixed line and its code, never its message', () => {
  const dns = Object.assign(new Error('getaddrinfo ENOTFOUND ep-secret-host.region.neon.tech'), { code: 'ENOTFOUND' })
  expect(safeErrorLine(dns, 'Could not connect to ep-x.')).toBe('Could not connect to ep-x. (ENOTFOUND)')
  const auth = Object.assign(new Error('password authentication failed for user "secret_role"'), { code: '28P01' })
  expect(safeErrorLine(auth, 'Failed.')).toBe('Failed. (28P01)')
  // drizzle wraps the driver error: the code is read from its cause
  const wrapped = new Error('Failed query: select ...', { cause: Object.assign(new Error('column "x" does not exist'), { code: '42703' }) })
  expect(safeErrorLine(wrapped, 'Failed.')).toBe('Failed. (42703)')
  expect(safeErrorLine(new Error('host ep-secret'), 'Failed.')).toBe('Failed.')
  expect(safeErrorLine('a string ep-secret', 'Failed.')).toBe('Failed.')
  // a code that is not a plain code is not printed either
  expect(safeErrorLine(Object.assign(new Error('x'), { code: 'user "secret_role"' }), 'Failed.')).toBe('Failed.')
})

describe('requireHostForApply: a write names its database', () => {
  test('a dry run needs no --host', () => {
    expect(() => requireHostForApply([], 'ep-copy')).not.toThrow()
    expect(() => requireHostForApply(['--host', 'anything'], 'ep-copy')).not.toThrow()
  })
  test('--apply without --host is refused, naming the label to give', () => {
    expect(() => requireHostForApply(['--apply'], 'ep-copy')).toThrow(RunnerError)
    expect(() => requireHostForApply(['--apply'], 'ep-copy')).toThrow('--apply needs --host <label>: the database label above (ep-copy).')
    expect(() => requireHostForApply(['--apply', '--host'], 'ep-copy')).toThrow('--apply needs --host')
  })
  test('--apply naming another database, or only the start of this one, is refused', () => {
    for (const other of ['ep-prod', 'ep', 'ep-cop', 'EP-COPY', 'ep-copy-pooler']) {
      expect(() => requireHostForApply(['--apply', '--host', other], 'ep-copy')).toThrow(`--host ${other} is not this database (ep-copy).`)
    }
  })
  test('--apply naming this database passes, in any order', () => {
    expect(() => requireHostForApply(['--apply', '--host', 'ep-copy'], 'ep-copy')).not.toThrow()
    expect(() => requireHostForApply(['--host', 'ep-copy', '--apply'], 'ep-copy')).not.toThrow()
  })
})

describe('checksums: an applied file never changes', () => {
  test('a checksum is the sha256 of the text, in hex', () => {
    expect(checksumOf('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(checksumOf('create table a ();\n')).toMatch(/^[0-9a-f]{64}$/)
    expect(checksumOf('create table a ();\n')).not.toBe(checksumOf('create table a ();'))
  })
  test('unchanged files are no change', () => {
    const files = [{ name: '0001_a.sql', checksum: checksumOf('a') }, { name: '0002_b.sql', checksum: checksumOf('b') }]
    expect(changedMigrations(files, files)).toEqual([])
  })
  test('one edited file is named', () => {
    const files = [{ name: '0001_a.sql', checksum: checksumOf('a edited') }, { name: '0002_b.sql', checksum: checksumOf('b') }]
    const applied = [{ name: '0001_a.sql', checksum: checksumOf('a') }, { name: '0002_b.sql', checksum: checksumOf('b') }]
    expect(changedMigrations(files, applied)).toEqual(['0001_a.sql'])
  })
  test('a stored checksum that is null is no change', () => {
    expect(changedMigrations([{ name: '0001_a.sql', checksum: checksumOf('a') }], [{ name: '0001_a.sql', checksum: null }])).toEqual([])
  })
  test('a file not yet applied, or an applied name with no file, is no change', () => {
    expect(changedMigrations([{ name: '0002_b.sql', checksum: checksumOf('b') }], [{ name: '0001_gone.sql', checksum: checksumOf('x') }])).toEqual([])
  })
  test('changed files come in name order', () => {
    const files = [{ name: '0002_b.sql', checksum: 'new' }, { name: '0001_a.sql', checksum: 'new' }]
    const applied = [{ name: '0001_a.sql', checksum: 'old' }, { name: '0002_b.sql', checksum: 'old' }]
    expect(changedMigrations(files, applied)).toEqual(['0001_a.sql', '0002_b.sql'])
  })
})
