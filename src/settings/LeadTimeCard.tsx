'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Notice from '@/kit/Notice'
import NumberField from '@/kit/NumberField'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { saveLeadTime } from './actions'

/** The order lead time: how many days after payment an order is due. A real form, as NumberField needs. */
export default function LeadTimeCard({ days: stored }: { days: number }) {
  const toast = useToast()
  const [days, setDays] = useState<number | null>(stored)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; field?: string } | null>(null)

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    let result: { ok: true } | { ok: false; message: string; fields?: Record<string, string> }
    try {
      result = await saveLeadTime({ days })
    } catch {
      result = { ok: false, message: 'That did not save. Try again.' }
    }
    setBusy(false)
    if (result.ok) toast.show('Lead time saved.')
    else setFailure({ message: result.message, field: result.fields?.days })
  }

  return (
    <Card title="Lead time">
      <form onSubmit={save} className="flex flex-col gap-3">
        <div className="flex items-end gap-3">
          <NumberField label="Due after" name="days" value={days} onChange={setDays} min={1} max={365} suffix="days" required error={failure?.field} />
          <Button variant="primary" type="submit" busy={busy}>
            Save
          </Button>
        </div>
        <Text size="sm" tone="muted">
          An order is due this many days after it is paid.
        </Text>
        {failure && <Notice tone="danger">{failure.message}</Notice>}
      </form>
    </Card>
  )
}
