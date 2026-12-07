import { fail, ok, type ActionResult } from './result'

test('ok carries its data, or none', () => {
  expect(ok({ id: 'a' })).toEqual({ ok: true, data: { id: 'a' } })
  expect(ok()).toEqual({ ok: true, data: undefined })
})

test('fail carries a message, and the marked fields when there are some', () => {
  expect(fail('That did not save.')).toEqual({ ok: false, message: 'That did not save.' })
  expect(fail('Check the marked fields.', { title: 'Required' })).toEqual({ ok: false, message: 'Check the marked fields.', fields: { title: 'Required' } })
})

test('a failure fits any result', () => {
  const result: ActionResult<{ id: string }> = fail('No.')
  expect(result.ok).toBe(false)
})

test('a result that promises data must be given it', () => {
  // @ts-expect-error: ok() with no payload is ActionResult<undefined>, not a result carrying an id
  const missing: ActionResult<{ id: string }> = ok()
  const given: ActionResult<{ id: string }> = ok({ id: 'a' })
  const none: ActionResult = ok()
  expect([missing.ok, given.ok, none.ok]).toEqual([true, true, true])
})
