'use client'

import { useState, type FormEvent } from 'react'
import { signOut } from 'next-auth/react'
import Button from '@/kit/Button'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { changeOwnPassword } from './actions'

/**
 * Your own new password: the current one, the new one, and the new one again. "Again" is checked here and never
 * sent. The action takes who you are from the session, never from this form. A change ends every session of
 * yours, this one too, so the form then signs you out to the sign-in page, which says why.
 */
export default function PasswordForm() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  // "Again" differing is found here, before anything is sent
  const [differ, setDiffer] = useState(false)
  const [done, setDone] = useState(false)
  const change = useAction(changeOwnPassword, {
    onDone: () => {
      setCurrent('')
      setNext('')
      setAgain('')
      setDone(true)
      void signOut({ callbackUrl: '/login?password=changed' })
    },
  })
  const message = differ ? 'Check the marked fields.' : change.message
  const fields = differ ? { again: 'The two new passwords differ.' } : change.fields

  function save(e: FormEvent) {
    e.preventDefault()
    setDone(false)
    setDiffer(next !== again)
    if (next !== again) return change.clear()
    void change.run({ current, next })
  }

  return (
    // method="post": a submit before hydration must never put a password in the address
    <form method="post" onSubmit={save} className="flex flex-col gap-4">
      <TextField label="Current password" type="password" name="current" value={current} onChange={setCurrent} required autoComplete="current-password" error={fields.current} />
      <TextField label="New password" type="password" name="next" value={next} onChange={setNext} required autoComplete="new-password" error={fields.next} />
      <TextField label="New again" type="password" name="again" value={again} onChange={setAgain} required autoComplete="new-password" error={fields.again} />
      <Text size="sm" tone="muted">
        At least 10 characters.
      </Text>
      {message && <Notice tone="danger">{message}</Notice>}
      {done && <Notice tone="ok">Your password is changed.</Notice>}
      <div className="flex justify-end">
        <Button variant="primary" type="submit" busy={change.busy}>
          Change password
        </Button>
      </div>
    </form>
  )
}
