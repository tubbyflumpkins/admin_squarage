'use client'

import { useState, type FormEvent } from 'react'
import { signIn } from 'next-auth/react'
import TextField from '@/kit/TextField'
import Button from '@/kit/Button'
import Text from '@/kit/Text'

const REFUSED = 'Wrong email or password.'

/** Email, password, Sign in. A refusal shows in place with both fields kept. */
export default function LoginForm({ callbackUrl }: { callbackUrl: string }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      const result = await signIn('credentials', { email, password, redirect: false })
      if (result?.ok && !result.error) {
        // A full navigation, so the next page reads the new session cookie on the server
        window.location.assign(callbackUrl)
        return
      }
    } catch {
      // The request failed: the same message, whatever the reason
    }
    setError(REFUSED)
    setBusy(false)
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <TextField label="Email" type="email" name="email" autoComplete="username" value={email} onChange={setEmail} required autoFocus />
      <TextField
        label="Password"
        type="password"
        name="password"
        autoComplete="current-password"
        value={password}
        onChange={setPassword}
        required
      />
      {error && (
        <div role="alert">
          <Text size="sm" tone="danger">
            {error}
          </Text>
        </div>
      )}
      <div className="flex">
        <Button variant="primary" type="submit" disabled={busy}>
          Sign in
        </Button>
      </div>
    </form>
  )
}
