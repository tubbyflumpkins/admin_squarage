'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { createProduct } from './actions'
import type { Collection } from './catalog'

/** The form in the dialog, made afresh each time it opens. Created, it lands on the new product's page. */
function NewProductForm({ collections, collectionId, onClose }: { collections: readonly Collection[]; collectionId: string | null; onClose: () => void }) {
  const router = useRouter()
  const [title, setTitle] = useState('')
  const [collection, setCollection] = useState(collectionId)
  // Created, it stays busy until the product's page has replaced this one
  const [leaving, startLeaving] = useTransition()
  const create = useAction(createProduct, { onDone: ({ id }) => startLeaving(() => router.push(`/products/${id}`)) })

  function submit(e: FormEvent) {
    e.preventDefault()
    void create.run({ title, collectionId: collection })
  }

  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="title" value={title} onChange={setTitle} placeholder="The Chuck" required autoFocus error={create.fields.title} />
        <Select
          label="Collection"
          name="collectionId"
          value={collection}
          options={collections.map((c) => ({ value: c.id, label: c.title }))}
          onChange={setCollection}
          placeholder="None"
          error={create.fields.collectionId}
        />
        {create.message && <Notice tone="danger">{create.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={create.busy || leaving}>
          Add
        </Button>
      </DialogActions>
    </form>
  )
}

/**
 * The Products page's one primary button: a name and a collection (the tab's own, to start), then on to the new
 * product's page.
 */
export default function NewProductButton({ collections, collectionId }: { collections: readonly Collection[]; collectionId: string | null }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        Add product
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="New product">
        {open && <NewProductForm collections={collections} collectionId={collectionId} onClose={() => setOpen(false)} />}
      </Dialog>
    </>
  )
}
