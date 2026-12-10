'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Notice from '@/kit/Notice'
import NumberField from '@/kit/NumberField'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { useAction } from '@/lib/useAction'
import { saveLeadTime } from './actions'

/** The order lead time: how many days after payment an order is due. A real form, as NumberField needs. */
export default function LeadTimeCard({ days: stored }: { days: number }) {
  const toast = useToast()
  const [days, setDays] = useState<number | null>(stored)
  const save = useAction(saveLeadTime, { onDone: () => toast.show('Lead time saved.') })

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ days })
  }

  return (
    <Card title="Lead time">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="flex items-end gap-3">
          <NumberField label="Due after" name="days" value={days} onChange={setDays} min={1} max={365} suffix="days" required error={save.fields.days} />
          <Button variant="primary" type="submit" busy={save.busy}>
            Save
          </Button>
        </div>
        <Text size="sm" tone="muted">
          An order is due this many days after it is paid.
        </Text>
        {save.message && <Notice tone="danger">{save.message}</Notice>}
      </form>
    </Card>
  )
}
