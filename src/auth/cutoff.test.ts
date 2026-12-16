import { createHmac } from 'node:crypto'
import { passwordProof, sessionStillValid } from './cutoff'

const SECRET = 'test-signing-secret'
const HASH = '$2b$10$aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const OTHER = '$2b$10$bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

describe('passwordProof', () => {
  test('is the first 22 characters of the base64url HMAC-SHA256 of the hash, keyed with the secret', () => {
    const expected = createHmac('sha256', SECRET).update(HASH).digest('base64url').slice(0, 22)
    expect(passwordProof(HASH, SECRET)).toBe(expected)
    expect(passwordProof(HASH, SECRET)).toMatch(/^[A-Za-z0-9_-]{22}$/)
  })

  test('another hash, or another secret, gives another proof; the proof never carries the hash', () => {
    expect(passwordProof(OTHER, SECRET)).not.toBe(passwordProof(HASH, SECRET))
    expect(passwordProof(HASH, 'another-secret')).not.toBe(passwordProof(HASH, SECRET))
    expect(passwordProof(HASH, SECRET)).not.toContain('aaaa')
  })

  test('an empty secret is refused: no proof is made without one', () => {
    expect(() => passwordProof(HASH, '')).toThrow()
  })
})

describe('sessionStillValid', () => {
  const current = passwordProof(HASH, SECRET)
  const old = passwordProof(OTHER, SECRET)

  test.each([
    // A proof: valid only when it is the proof of the hash stored now, cutoff or not
    ['the current proof, no cutoff', current, false, true],
    ['the current proof, with a cutoff', current, true, true],
    ['an old proof, no cutoff', old, false, false],
    ['an old proof, with a cutoff', old, true, false],
    ['an empty proof', '', false, false],
    ['a proof one character short', current.slice(0, -1), false, false],
    // No proof (signed in before proofs began): valid only while the user has no cutoff row
    ['no proof, no cutoff', undefined, false, true],
    ['no proof, with a cutoff', undefined, true, false],
  ] as const)('%s', (_, tokenProof, hasCutoff, valid) => {
    expect(sessionStillValid(tokenProof, current, hasCutoff)).toBe(valid)
  })

  test('a proof that is not a string is not valid', () => {
    for (const odd of [null, 0, 1, {}, [current]]) {
      expect(sessionStillValid(odd as unknown as string, current, false)).toBe(false)
    }
  })
})
