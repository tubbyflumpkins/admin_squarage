'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Facts from '@/kit/Facts'
import Notice from '@/kit/Notice'
import Segmented from '@/kit/Segmented'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import TextField from '@/kit/TextField'
import { serviceInForce } from '@/shipping/labels'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { saveOrderDetails } from './actions'
import { CHANNELS, DELIVERIES, DELIVERY_LABELS, type Delivery, type Order } from './order'

type Customer = Pick<Order, 'id' | 'customerName' | 'customerEmail' | 'delivery' | 'address' | 'channel'> & Pick<Order, 'customerPhone' | 'shippingService'>
type Form = { customerName: string; customerEmail: string; delivery: Delivery; address: string; channel: string }

const DELIVERY_OPTIONS = DELIVERIES.map((value) => ({ value, label: DELIVERY_LABELS[value] }))
const sameForm = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((key) => a[key] === b[key])
/** An empty value, said in words. */
const orNone = (text: string) => (text.trim() === '' ? <Text as="span" tone="muted">None</Text> : text)

/** The customer's fields. While anything differs from what it opened with, closing asks first. */
function CustomerForm({ customer, addressIsData, onClose, guard }: { customer: Customer; addressIsData: boolean; onClose: () => void; guard: CloseGuard }) {
  const [start] = useState<Form>(() => ({
    customerName: customer.customerName,
    customerEmail: customer.customerEmail,
    delivery: customer.delivery,
    address: customer.address,
    channel: customer.channel,
  }))
  const [form, setForm] = useState(start)
  const save = useAction(saveOrderDetails, { onDone: onClose })
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed: !sameForm(form, start), onClose })
  const set = <K extends keyof Form>(key: K) => (value: Form[K]) => {
    stopAsking()
    setForm((f) => ({ ...f, [key]: value }))
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ id: customer.id, ...form })
  }

  // A value stored that the list lacks (an old tracker's channel) stays choosable
  const channels = [...CHANNELS, ...(start.channel !== '' && !(CHANNELS as readonly string[]).includes(start.channel) ? [start.channel] : [])]
  const fields = save.fields
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="customerName" value={form.customerName} onChange={set('customerName')} required error={fields.customerName} />
        <TextField label="Email" name="customerEmail" type="email" value={form.customerEmail} onChange={set('customerEmail')} error={fields.customerEmail} />
        <Segmented label="Delivery" options={DELIVERY_OPTIONS} value={form.delivery} onChange={set('delivery')} />
        {addressIsData ? (
          <Text size="sm" tone="muted">
            The address is changed on the Shipping card, with Change address.
          </Text>
        ) : (
          <TextField label="Address" name="address" value={form.address} onChange={set('address')} multiline rows={3} error={fields.address} />
        )}
        <Select
          label="Came from"
          name="channel"
          value={form.channel === '' ? null : form.channel}
          options={channels.map((name) => ({ value: name, label: name }))}
          onChange={(value) => set('channel')(value ?? '')}
          error={fields.channel}
        />
        {save.message && <Notice tone="danger">{save.message}</Notice>}
        {asking && !save.message && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      <DialogActions>
        {asking ? (
          <Button onClick={onClose} disabled={save.busy}>
            Discard
          </Button>
        ) : (
          <Button onClick={requestClose}>Cancel</Button>
        )}
        <Button variant="primary" type="submit" busy={save.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/** The order's customer: who, how to reach them, how it gets to them, where it came from. Edit opens the fields. */
export default function CustomerCard({ customer, addressIsData = false, confirmation = null }: { customer: Customer; /** The order's address is data (what a label goes to): it is changed on the Shipping card, not here */ addressIsData?: boolean; /** "Confirmation sent 12/16" and the like, from the Emails tab's log; null when the order has none */ confirmation?: string | null }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const { guard, requestClose } = useGuardedClose(close)
  return (
    <Card title="Customer" action={<Button size="sm" onClick={() => setOpen(true)}>Edit</Button>}>
      <Facts
        rows={[
          { label: 'Name', value: customer.customerName },
          { label: 'Email', value: orNone(customer.customerEmail) },
          ...(customer.customerPhone ? [{ label: 'Phone', value: customer.customerPhone }] : []),
          { label: 'Delivery', value: serviceInForce(customer.delivery, customer.shippingService ?? null) ?? DELIVERY_LABELS[customer.delivery] },
          { label: 'Address', value: orNone(customer.address) },
          { label: 'Came from', value: orNone(customer.channel) },
        ]}
      />
      {confirmation !== null && (
        <div className="mt-3">
          <Text size="sm" tone="muted">
            <TextLink href="/emails">{confirmation}</TextLink>
          </Text>
        </div>
      )}
      <Dialog open={open} onClose={requestClose} title="Customer" width="w-[min(92vw,560px)]">
        {open && <CustomerForm customer={customer} addressIsData={addressIsData} onClose={close} guard={guard} />}
      </Dialog>
    </Card>
  )
}
