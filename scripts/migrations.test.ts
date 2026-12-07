import { databaseLabel, pendingMigrations } from './migrations'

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
