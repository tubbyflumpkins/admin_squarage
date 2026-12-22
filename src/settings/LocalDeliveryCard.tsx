'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import NumberField from '@/kit/NumberField'
import Text from '@/kit/Text'
import Toggle from '@/kit/Toggle'
import { useToast } from '@/kit/Toast'
import { stateName } from '@/shipping/states'
import { useAction } from '@/lib/useAction'
import { saveLocalDelivery } from './actions'
import { MAX_RADIUS_MILES, localDeliveryWords, type LocalDelivery } from './shippingValues'

/** What a first save starts from: off, near, free. */
const START = { enabled: false, radiusMiles: 10, feeCents: 0 }

/** What the ship-from lets local delivery do: it has none, its ZIP is in the table of ZIPs that distances come from, or it is not. */
export type ShipFromForDelivery = { state: string; zip: string; zipKnown: boolean } | null

/**
 * Local delivery near the studio: on or off, how far in miles, its fee (0 allowed, which is free), and an optional
 * order amount from which it is free (the items' subtotal, before any discount, tax or delivery). Said as
 * the rule works: an address in the ship-from's state, within the radius of the ship-from's ZIP, in a straight line.
 */
export default function LocalDeliveryCard({ localDelivery, shipFrom }: { localDelivery: LocalDelivery | null; shipFrom: ShipFromForDelivery }) {
  return <LocalDeliveryForm key={JSON.stringify(localDelivery)} localDelivery={localDelivery} shipFrom={shipFrom} />
}

function LocalDeliveryForm({ localDelivery, shipFrom }: { localDelivery: LocalDelivery | null; shipFrom: ShipFromForDelivery }) {
  const toast = useToast()
  const [enabled, setEnabled] = useState((localDelivery ?? START).enabled)
  const [radius, setRadius] = useState<number | null>((localDelivery ?? START).radiusMiles)
  const [fee, setFee] = useState<number | null>((localDelivery ?? START).feeCents)
  const [freeFrom, setFreeFrom] = useState<number | null>(localDelivery?.freeFromCents ?? null)
  const save = useAction(saveLocalDelivery, { onDone: () => toast.show('Local delivery saved.') })

  function submit(e: FormEvent) {
    e.preventDefault()
    // An empty Free from is left out, so the stored row is what it was before the field existed
    void save.run({ enabled, radiusMiles: radius, feeCents: fee, ...(freeFrom === null ? {} : { freeFromCents: freeFrom }) })
  }

  const where = shipFrom === null ? 'the ship-from state' : stateName(shipFrom.state)
  return (
    <Card title="Local delivery">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {localDelivery === null && <Text tone="muted">Not set. Nothing is offered.</Text>}
        <Toggle label="Offer local delivery" checked={enabled} onChange={setEnabled} />
        <div className="flex items-start gap-4">
          <NumberField label="Distance" name="radiusMiles" value={radius} onChange={setRadius} min={1} max={MAX_RADIUS_MILES} suffix="miles" required error={save.fields.radiusMiles} />
          <div className="w-36">
            <MoneyField label="Fee" name="feeCents" cents={fee} onChange={setFee} required error={save.fields.feeCents} />
          </div>
          <div className="w-36">
            <MoneyField label="Free from" name="freeFromCents" cents={freeFrom} onChange={setFreeFrom} error={save.fields.freeFromCents} />
          </div>
        </div>
        <Text size="sm" tone="muted">
          {enabled
            ? `${fee === null ? '' : `${localDeliveryWords({ feeCents: fee, ...(freeFrom === null ? {} : { freeFromCents: freeFrom }) })} `}Offered to addresses in ${where} within ${radius ?? '…'} miles of the ship-from ZIP, measured in a straight line.`
            : 'Off. No local delivery is offered.'}
        </Text>
        {shipFrom === null && <Notice tone="neutral">Set where it ships from first. Local delivery is measured from that ZIP.</Notice>}
        {shipFrom !== null && !shipFrom.zipKnown && (
          <Notice tone="neutral">{`Local delivery cannot be worked out for ZIP ${shipFrom.zip}. Only California ZIPs are known, so it is never offered.`}</Notice>
        )}
        {save.message && <Notice tone="danger">{save.message}</Notice>}
        <div>
          <Button variant="primary" type="submit" busy={save.busy}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  )
}

