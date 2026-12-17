'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useToast } from '@/kit/Toast'
import { STATE_OPTIONS } from '@/shipping/states'
import { useAction } from '@/lib/useAction'
import { saveShipFrom } from './actions'
import type { ShipFrom } from './shippingValues'

const BLANK = { name: '', street1: '', street2: '', city: '', state: null as string | null, zip: '', phone: '', email: '' }

/**
 * Where parcels are sent from: the studio's name, street, line 2, city, state, ZIP and phone. Nothing is
 * pre-filled: until it is saved the card says so, and carrier prices and local delivery have nothing to go on.
 */
export default function ShipFromCard({ shipFrom }: { shipFrom: ShipFrom | null }) {
  // The form opens afresh from what is stored when that changes (a save, another tab)
  return <ShipFromForm key={JSON.stringify(shipFrom)} shipFrom={shipFrom} />
}

function ShipFromForm({ shipFrom }: { shipFrom: ShipFrom | null }) {
  const toast = useToast()
  const [form, setForm] = useState({ ...BLANK, ...(shipFrom ?? {}), email: shipFrom?.email ?? '' })
  const save = useAction(saveShipFrom, { onDone: () => toast.show('Ship-from saved.') })
  const set = <K extends keyof typeof BLANK>(key: K) => (value: (typeof BLANK)[K]) => setForm((f) => ({ ...f, [key]: value }))

  function submit(e: FormEvent) {
    e.preventDefault()
    // An email left empty is not sent at all, so a studio that gives none stores exactly what it stored before the field existed
    const { email, ...rest } = form
    void save.run(email.trim() === '' ? rest : { ...rest, email })
  }

  const fields = save.fields
  return (
    <Card title="Ships from">
      <form onSubmit={submit} className="flex flex-col gap-4">
        {shipFrom === null && <Text tone="muted">Not set. Carrier prices and local delivery need this.</Text>}
        <TextField label="Business name" name="name" value={form.name} onChange={set('name')} required autoComplete="organization" error={fields.name} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField label="Street" name="street1" value={form.street1} onChange={set('street1')} required autoComplete="address-line1" error={fields.street1} />
          <TextField label="Line 2" name="street2" value={form.street2} onChange={set('street2')} autoComplete="address-line2" error={fields.street2} />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[3fr_2fr_1.5fr]">
          <div>
            <TextField label="City" name="city" value={form.city} onChange={set('city')} required autoComplete="address-level2" error={fields.city} />
          </div>
          <div>
            <Select label="State" name="state" value={form.state} options={STATE_OPTIONS} onChange={set('state')} placeholder="Pick one" required error={fields.state} />
          </div>
          <div>
            <TextField label="ZIP" name="zip" value={form.zip} onChange={set('zip')} required autoComplete="postal-code" error={fields.zip} />
          </div>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <TextField label="Phone" name="phone" value={form.phone} onChange={set('phone')} required autoComplete="tel" error={fields.phone} />
          <TextField label="Email" name="email" type="email" value={form.email} onChange={set('email')} autoComplete="email" error={fields.email} />
        </div>
        <Text size="sm" tone="muted">
          The phone is sent to the carrier with each rate request, so it should be a number they can call. The email is optional. USPS needs it on a label. It is never shown to customers.
        </Text>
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
