'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import { useToast } from '@/kit/Toast'
import { callAction } from '@/lib/useAction'
import { sendEmailRow } from './actions'

/** "Send now" on a waiting row, "Send again" on a failed one. The answer is a toast; the log refreshes itself. */
export default function SendButton({ id, label }: { id: string; label: string }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  async function send() {
    setBusy(true)
    const result = await callAction(sendEmailRow, { id })
    setBusy(false)
    if (result.ok) toast.show(result.data.message)
    else toast.show(result.message, 'danger')
  }
  return (
    <Button size="sm" busy={busy} onClick={() => void send()}>
      {label}
    </Button>
  )
}
