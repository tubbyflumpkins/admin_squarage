'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Facts from '@/kit/Facts'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { saveProductDetails } from './actions'
import { productPath, tagsText, type Collection, type Product } from './catalog'

type Details = Pick<Product, 'id' | 'title' | 'handle' | 'collectionId' | 'collectionTitle' | 'description' | 'sizeText' | 'productType' | 'tags'>
type Form = { title: string; handle: string; collectionId: string | null; description: string; sizeText: string; productType: string; tags: string }

const sameForm = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((key) => a[key] === b[key])
/** An empty value, said in words. */
const orNone = (text: string) => (text.trim() === '' ? <Text as="span" tone="muted">None</Text> : text)

/** The details' fields. While anything differs from what it opened with, closing asks first. */
function DetailsForm({ product, collections, onClose, guard }: { product: Details; collections: readonly Collection[]; onClose: () => void; guard: CloseGuard }) {
  const [start] = useState<Form>(() => ({
    title: product.title,
    handle: product.handle,
    collectionId: product.collectionId,
    description: product.description,
    sizeText: product.sizeText,
    productType: product.productType,
    tags: tagsText(product.tags),
  }))
  const [form, setForm] = useState(start)
  const save = useAction(saveProductDetails, { onDone: onClose })
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed: !sameForm(form, start), onClose })
  const set = <K extends keyof Form>(key: K) => (value: Form[K]) => {
    stopAsking()
    setForm((f) => ({ ...f, [key]: value }))
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ id: product.id, ...form })
  }

  const fields = save.fields
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="title" value={form.title} onChange={set('title')} required error={fields.title} />
        <div className="flex flex-col gap-1">
          <TextField label="Address on the website" name="handle" value={form.handle} onChange={set('handle')} required error={fields.handle} />
          <Text size="sm" tone="muted">
            {productPath(form.handle.trim())}
          </Text>
        </div>
        <Select
          label="Collection"
          name="collectionId"
          value={form.collectionId}
          options={collections.map((c) => ({ value: c.id, label: c.title }))}
          onChange={set('collectionId')}
          placeholder="None"
          error={fields.collectionId}
        />
        <TextField label="Description" name="description" value={form.description} onChange={set('description')} multiline rows={5} error={fields.description} />
        <TextField label="Size" name="sizeText" value={form.sizeText} onChange={set('sizeText')} placeholder="48 x 24 x 30 in" error={fields.sizeText} />
        <TextField label="Type" name="productType" value={form.productType} onChange={set('productType')} placeholder="Desk" error={fields.productType} />
        <TextField label="Tags" name="tags" value={form.tags} onChange={set('tags')} placeholder="walnut, desk" error={fields.tags} />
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

/** A product's details: its address on the website, collection, type, size, tags and description. Edit opens the fields. */
export default function DetailsCard({ product, collections }: { product: Details; collections: readonly Collection[] }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const { guard, requestClose } = useGuardedClose(close)
  return (
    <Card title="Details" action={<Button size="sm" onClick={() => setOpen(true)}>Edit</Button>}>
      <Facts
        rows={[
          { label: 'Address on the website', value: productPath(product.handle) },
          { label: 'Collection', value: orNone(product.collectionTitle ?? '') },
          { label: 'Type', value: orNone(product.productType) },
          { label: 'Size', value: orNone(product.sizeText) },
          { label: 'Tags', value: orNone(tagsText(product.tags)) },
          { label: 'Description', value: orNone(product.description) },
        ]}
      />
      <Dialog open={open} onClose={requestClose} title="Details" width="w-[min(92vw,600px)]">
        {open && <DetailsForm product={product} collections={collections} onClose={close} guard={guard} />}
      </Dialog>
    </Card>
  )
}
