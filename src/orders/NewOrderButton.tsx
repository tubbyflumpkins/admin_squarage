'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { createOrder } from './actions'

/** The form in the dialog, made afresh each time it opens. Created, it lands on the new order. */
function NewOrderForm({ onClose }: { onClose: () => void }) {
  const router = useRouter()
  const [name, setName] = useState('')
  // Created, it stays busy until the order's page has replaced this one
  const [leaving, startLeaving] = useTransition()
  const create = useAction(createOrder, { onDone: ({ id }) => startLeaving(() => router.push(`/orders/${id}`)) })

  function submit(e: FormEvent) {
    e.preventDefault()
    void create.run({ customerName: name })
  }

  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Customer" name="customerName" value={name} onChange={setName} placeholder="Sarah K." required autoFocus error={create.fields.customerName} />
        {create.message && <Notice tone="danger">{create.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={create.busy || leaving}>
          Create
        </Button>
      </DialogActions>
    </form>
  )
}

/** The orders page's one primary button: the customer's name, and on to the new order's page. */
export default function NewOrderButton() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        New order
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="New order">
        {open && <NewOrderForm onClose={() => setOpen(false)} />}
      </Dialog>
    </>
  )
}
