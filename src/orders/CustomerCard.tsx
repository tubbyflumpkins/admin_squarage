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
import { addressFieldsOf, addressFromText, addressLines, type AddressFields } from './address'
import { CHANNELS, DELIVERIES, DELIVERY_LABELS, type Delivery, type Order } from './order'

type Customer = Pick<Order, 'id' | 'customerName' | 'customerEmail' | 'delivery' | 'address' | 'channel'> & Pick<Order, 'customerPhone' | 'shippingService' | 'shipTo'>
type Form = { customerName: string; customerEmail: string; customerPhone: string; delivery: Delivery; channel: string } & AddressFields

const DELIVERY_OPTIONS = DELIVERIES.map((value) => ({ value, label: DELIVERY_LABELS[value] }))
const sameForm = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((key) => a[key] === b[key])
/** An empty value, said in words. */
const orNone = (text: string) => (text.trim() === '' ? <Text as="span" tone="muted">None</Text> : text)

/**
 * The customer's fields, one form: who, how to reach them, how the order gets to them, the address as its own
 * fields, where the order came from. The address opens with what is stored: the order's address as data (a
 * website order's, as the customer typed it at checkout), or an older order's typed text read as an address when
 * it plainly is one. A text that is not is shown above the empty fields, to retype; left empty, it stays as it
 * is. A pickup has no address fields. The name it goes to follows the customer's name while the two are the
 * same. While anything differs from what it opened with, closing asks first.
 */
function CustomerForm({ customer, onClose, guard }: { customer: Customer; onClose: () => void; guard: CloseGuard }) {
  const [start] = useState<Form>(() => ({
    customerName: customer.customerName,
    customerEmail: customer.customerEmail,
    customerPhone: customer.customerPhone ?? '',
    delivery: customer.delivery,
    channel: customer.channel,
    ...addressFieldsOf(customer.shipTo ?? null, customer.address, customer.customerName),
  }))
  const [form, setForm] = useState(start)
  const save = useAction(saveOrderDetails, { onDone: onClose })
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed: !sameForm(form, start), onClose })
  const set = <K extends keyof Form>(key: K) => (value: Form[K]) => {
    stopAsking()
    setForm((f) => ({ ...f, [key]: value }))
  }
  const setName = (customerName: string) => {
    stopAsking()
    setForm((f) => ({ ...f, customerName, shipName: f.shipName === f.customerName ? customerName : f.shipName }))
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ id: customer.id, ...form })
  }

  // A value stored that the list lacks (an old tracker's channel) stays choosable
  const channels = [...CHANNELS, ...(start.channel !== '' && !(CHANNELS as readonly string[]).includes(start.channel) ? [start.channel] : [])]
  // An older order's address, typed as a text the fields could not be filled from
  const unread = !customer.shipTo && customer.address.trim() !== '' && addressFromText(customer.address) === null ? customer.address.trim() : null
  const fields = save.fields
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="customerName" value={form.customerName} onChange={setName} required autoComplete="off" error={fields.customerName} />
        <div className="grid grid-cols-2 gap-4">
          <TextField label="Email" name="customerEmail" type="email" value={form.customerEmail} onChange={set('customerEmail')} autoComplete="off" error={fields.customerEmail} />
          <TextField label="Phone" name="customerPhone" value={form.customerPhone} onChange={set('customerPhone')} autoComplete="off" error={fields.customerPhone} />
        </div>
        <Segmented label="Delivery" options={DELIVERY_OPTIONS} value={form.delivery} onChange={set('delivery')} />
        {form.delivery !== 'pickup' && (
          <div role="group" aria-label="Address" className="flex flex-col gap-4">
            {unread !== null && (
              <Text size="sm" tone="muted">
                The address on file is {unread.replace(/\s*\n\s*/g, ', ')}. Type it into the fields to replace it.
              </Text>
            )}
            <TextField label="Ship to" name="shipName" value={form.shipName} onChange={set('shipName')} autoComplete="off" error={fields.name ?? fields.shipName} />
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-4">
              <TextField label="Street" name="line1" value={form.line1} onChange={set('line1')} autoComplete="off" error={fields.line1} />
              <TextField label="Apartment" name="line2" value={form.line2} onChange={set('line2')} autoComplete="off" error={fields.line2} />
            </div>
            <div className="grid grid-cols-[minmax(0,2fr)_5rem_minmax(0,1fr)] gap-4">
              <TextField label="City" name="city" value={form.city} onChange={set('city')} autoComplete="off" error={fields.city} />
              <TextField label="State" name="state" value={form.state} onChange={set('state')} placeholder="CA" autoComplete="off" error={fields.state} />
              <TextField label="ZIP" name="postalCode" value={form.postalCode} onChange={set('postalCode')} autoComplete="off" error={fields.postalCode} />
            </div>
          </div>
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

/**
 * The order's customer: who, how to reach them, how it gets to them and where (the address a line each), where
 * the order came from. One Edit opens every field, the address among them: an order's address is changed here
 * and nowhere else, and the Shipping card and the label read it.
 */
export default function CustomerCard({ customer, confirmation = null }: { customer: Customer; /** "Confirmation sent 12/16" and the like, from the Emails tab's log; null when the order has none */ confirmation?: string | null }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const { guard, requestClose } = useGuardedClose(close)
  const address = addressLines(customer.shipTo ?? null, customer.address, customer.customerName)
  return (
    <Card title="Customer" action={<Button size="sm" onClick={() => setOpen(true)}>Edit</Button>}>
      <Facts
        rows={[
          { label: 'Name', value: customer.customerName },
          { label: 'Email', value: orNone(customer.customerEmail) },
          { label: 'Phone', value: orNone(customer.customerPhone ?? '') },
          { label: 'Delivery', value: serviceInForce(customer.delivery, customer.shippingService ?? null) ?? DELIVERY_LABELS[customer.delivery] },
          // A pickup has no address; one it was given before it became a pickup still shows
          ...(customer.delivery !== 'pickup' || address.length > 0 ? [{ label: 'Address', value: orNone(address.join('\n')) }] : []),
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
        {open && <CustomerForm customer={customer} onClose={close} guard={guard} />}
      </Dialog>
    </Card>
  )
}
