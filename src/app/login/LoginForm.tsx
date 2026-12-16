'use client'

import { useState, type FormEvent } from 'react'
import { signIn } from 'next-auth/react'
import TextField from '@/kit/TextField'
import Button from '@/kit/Button'
import Text from '@/kit/Text'
import { safeCallbackUrl } from '@/auth/paths'
import { navigate } from './navigate'

const REFUSED = 'Wrong email or password.'
const UNREACHABLE = 'Could not reach the server. Try again.'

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
        // Checked again here: the page checks it too, but the form must not trust its prop
        navigate(safeCallbackUrl(callbackUrl))
        return
      }
      // Only next-auth's own refusal is a wrong password; any other answer is the server failing
      setError(result?.status === 401 && result.error === 'CredentialsSignin' ? REFUSED : UNREACHABLE)
    } catch {
      // The request never got an answer (the network is down): not a wrong password
      setError(UNREACHABLE)
    }
    setBusy(false)
  }

  return (
    // method="post": a submit before hydration must never put the password in the address
    <form method="post" onSubmit={submit} className="flex flex-col gap-4">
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
