import { mailVerdict } from './guard'

const TO = 'Someone@Squarage.Test'

describe('outside production', () => {
  for (const VERCEL_ENV of [undefined, '', 'preview', 'development', 'Production', ' production']) {
    test(`VERCEL_ENV ${JSON.stringify(VERCEL_ENV)}: only the allowed address, trimmed and without regard to case`, () => {
      expect(mailVerdict({ VERCEL_ENV, MAIL_ALLOWED_TO: '  someone@squarage.test ' }, TO)).toEqual({ send: true })
      expect(mailVerdict({ VERCEL_ENV, MAIL_ALLOWED_TO: 'someone@squarage.test' }, ' someone@squarage.test\n')).toEqual({ send: true })
      expect(mailVerdict({ VERCEL_ENV, MAIL_ALLOWED_TO: 'someone@squarage.test' }, 'other@squarage.test')).toEqual({ send: false, why: 'not_allowed' })
    })
  }

  test('unset, empty or blank: nothing is sent at all', () => {
    for (const MAIL_ALLOWED_TO of [undefined, '', '   ']) expect(mailVerdict({ VERCEL_ENV: 'preview', MAIL_ALLOWED_TO }, TO)).toEqual({ send: false, why: 'unset' })
  })

  test('a list, a display name or a lookalike is not the allowed address', () => {
    const env = { VERCEL_ENV: 'preview', MAIL_ALLOWED_TO: 'someone@squarage.test' }
    for (const to of ['someone@squarage.test, other@squarage.test', 'Someone <someone@squarage.test>', 'xsomeone@squarage.test', 'someone@squarage.test.evil.test', '']) {
      expect(mailVerdict(env, to).send).toBe(false)
    }
  })
})

describe('in production', () => {
  test('every address is sent to, and MAIL_ALLOWED_TO is ignored', () => {
    expect(mailVerdict({ VERCEL_ENV: 'production' }, TO)).toEqual({ send: true })
    expect(mailVerdict({ VERCEL_ENV: 'production', MAIL_ALLOWED_TO: 'other@squarage.test' }, TO)).toEqual({ send: true })
  })
})
