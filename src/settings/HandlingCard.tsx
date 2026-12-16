'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { useAction } from '@/lib/useAction'
import { saveShippingHandling } from './actions'
import type { Handling } from './shippingValues'

/**
 * Handling: dollars added once to each carrier price (UPS, FedEx). Not added to local delivery or to freight, which
 * have prices of their own.
 */
export default function HandlingCard({ handling }: { handling: Handling }) {
  return <HandlingForm key={handling.cents} handling={handling} />
}

function HandlingForm({ handling }: { handling: Handling }) {
  const toast = useToast()
  const [cents, setCents] = useState<number | null>(handling.cents)
  const save = useAction(saveShippingHandling, { onDone: () => toast.show('Handling saved.') })

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ cents })
  }

  return (
    <Card title="Handling">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="flex items-end gap-3">
          <div className="w-52">
            <MoneyField label="Added to each carrier price" name="cents" cents={cents} onChange={setCents} required error={save.fields.cents} />
          </div>
          <Button variant="primary" type="submit" busy={save.busy}>
            Save
          </Button>
        </div>
        <Text size="sm" tone="muted">
          Added once to each UPS or FedEx price a customer sees. Not added to local delivery or freight.
        </Text>
        {save.message && <Notice tone="danger">{save.message}</Notice>}
      </form>
    </Card>
  )
}
