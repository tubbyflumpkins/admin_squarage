'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { changeOwnPassword } from './actions'

type Failure = { message: string; fields?: Record<string, string> }

/**
 * Your own new password: the current one, the new one, and the new one again. "Again" is checked here and never
 * sent. The action takes who you are from the session, never from this form.
 */
export default function PasswordForm() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [done, setDone] = useState(false)

  async function save(e: FormEvent) {
    e.preventDefault()
    setDone(false)
    if (next !== again) {
      setFailure({ message: 'Check the marked fields.', fields: { again: 'The two new passwords differ.' } })
      return
    }
    setBusy(true)
    setFailure(null)
    let result: { ok: true } | ({ ok: false } & Failure)
    try {
      result = await changeOwnPassword({ current, next })
    } catch {
      result = { ok: false, message: 'That did not save. Try again.' }
    }
    setBusy(false)
    if (!result.ok) return setFailure(result)
    setCurrent('')
    setNext('')
    setAgain('')
    setDone(true)
  }

  return (
    // method="post": a submit before hydration must never put a password in the address
    <form method="post" onSubmit={save} className="flex flex-col gap-4">
      <TextField label="Current password" type="password" name="current" value={current} onChange={setCurrent} required autoComplete="current-password" error={failure?.fields?.current} />
      <TextField label="New password" type="password" name="next" value={next} onChange={setNext} required autoComplete="new-password" error={failure?.fields?.next} />
      <TextField label="New again" type="password" name="again" value={again} onChange={setAgain} required autoComplete="new-password" error={failure?.fields?.again} />
      <Text size="sm" tone="muted">
        At least 10 characters.
      </Text>
      {failure && <Notice tone="danger">{failure.message}</Notice>}
      {done && <Notice tone="ok">Your password is changed.</Notice>}
      <div className="flex justify-end">
        <Button variant="primary" type="submit" busy={busy}>
          Change password
        </Button>
      </div>
    </form>
  )
}
