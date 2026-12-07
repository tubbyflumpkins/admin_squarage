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
