'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Divider from '@/kit/Divider'
import Notice from '@/kit/Notice'
import NumberField from '@/kit/NumberField'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { useAction } from '@/lib/useAction'
import { saveBuildOwner, saveLeadTime } from './actions'

/**
 * The orders' settings. The lead time: how many days after payment an order is due (a real form, as NumberField
 * needs). And who an order's build tasks go to: one of the people, or nobody, saved as it is picked.
 */
export default function LeadTimeCard({
  days: stored,
  buildOwnerId,
  people,
}: {
  days: number
  buildOwnerId: string | null
  people: { id: string; name: string }[]
}) {
  const toast = useToast()
  const [days, setDays] = useState<number | null>(stored)
  const save = useAction(saveLeadTime, { onDone: () => toast.show('Lead time saved.') })
  const [owner, setOwner] = useState(buildOwnerId)
  const saveOwner = useAction(saveBuildOwner)

  // The stored owner changed under the card (saved here, or in another tab): the picker follows
  const [seenOwner, setSeenOwner] = useState(buildOwnerId)
  if (buildOwnerId !== seenOwner) {
    setSeenOwner(buildOwnerId)
    setOwner(buildOwnerId)
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ days })
  }

  async function pickOwner(userId: string | null) {
    setOwner(userId)
    if (await saveOwner.run({ userId })) {
      const name = people.find((person) => person.id === userId)?.name
      toast.show(name ? `Build tasks go to ${name}.` : 'Build tasks go to nobody.')
    } else setOwner(buildOwnerId)
  }

  return (
    <Card title="Orders">
      <div className="flex flex-col gap-4">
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
        <Divider />
        <div className="flex flex-col gap-3">
          <Select
            label="Build tasks go to"
            name="buildOwnerId"
            value={owner}
            options={people.map((person) => ({ value: person.id, label: person.name }))}
            onChange={(userId) => void pickOwner(userId)}
            placeholder="Nobody"
            disabled={saveOwner.busy}
            error={saveOwner.fields.userId ?? saveOwner.message ?? undefined}
          />
          <Text size="sm" tone="muted">
            A paid order makes one build task for each item to make.
          </Text>
        </div>
      </div>
    </Card>
  )
}
