'use client'

import { useState, type FormEvent, type ReactNode } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Facts from '@/kit/Facts'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import TextLink from '@/kit/TextLink'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { saveProductDetails } from './actions'
import { productPath, tagsText, type Collection, type Product } from './catalog'
import { HELD_BY_WEBSITE, WHERE_SHOWN, websiteAddress, type WebsiteField, type WebsitePage } from './website'

type Details = Pick<Product, 'id' | 'title' | 'handle' | 'collectionId' | 'collectionTitle' | 'description' | 'sizeText' | 'productType' | 'tags' | 'onWebsite'>
type Form = { title: string; handle: string; collectionId: string | null; description: string; sizeText: string; productType: string; tags: string }

const sameForm = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((key) => a[key] === b[key])
/** An empty value, said in words. */
const orNone = (text: string) => (text.trim() === '' ? <Text as="span" tone="muted">None</Text> : text)

/** A field with, quiet under it, where the website shows it. */
function Shown({ where, children }: { where: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      {children}
      <Text size="sm" tone="muted">
        {where}
      </Text>
    </div>
  )
}

/** The details' fields, each with where the website shows it. While anything differs from what it opened with, closing asks first. */
function DetailsForm({ product, collections, page, onClose, guard }: { product: Details; collections: readonly Collection[]; page: WebsitePage; onClose: () => void; guard: CloseGuard }) {
  const where = WHERE_SHOWN[page]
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
        <Shown where={where.title}>
          <TextField label="Name" name="title" value={form.title} onChange={set('title')} required error={fields.title} />
        </Shown>
        <Shown where={where.description}>
          <TextField label="Description" name="description" value={form.description} onChange={set('description')} multiline rows={5} error={fields.description} />
        </Shown>
        <Shown where={where.sizeText}>
          <TextField label="Size" name="sizeText" value={form.sizeText} onChange={set('sizeText')} placeholder="48 x 24 x 30 in" error={fields.sizeText} />
        </Shown>
        <Shown where={where.productType}>
          <TextField label="Type" name="productType" value={form.productType} onChange={set('productType')} placeholder="Desk" error={fields.productType} />
        </Shown>
        <Shown where={where.tags}>
          <TextField label="Tags" name="tags" value={form.tags} onChange={set('tags')} placeholder="walnut, desk" error={fields.tags} />
        </Shown>
        <Shown where={where.collection}>
          <Select
            label="Collection"
            name="collectionId"
            value={form.collectionId}
            options={collections.map((c) => ({ value: c.id, label: c.title }))}
            onChange={set('collectionId')}
            placeholder="None"
            error={fields.collectionId}
          />
        </Shown>
        <Shown where={productPath(form.handle.trim())}>
          <TextField label="Address on the website" name="handle" value={form.handle} onChange={set('handle')} required error={fields.handle} />
        </Shown>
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
 * A product's details: the text admin holds that the website shows or reads (its name, description, size, type,
 * tags and collection), each with a quiet line of where it appears on the website for the page that draws this
 * product (website.ts), then its address there (a link to the live page while it is on the website) and one
 * line of what the website's page shows that it keeps itself. Edit opens the fields, labelled the same way. The
 * two other texts the website reads are with what they describe: a photo's alt text in its dialog, an option's
 * values in Options and prices.
 */
export default function DetailsCard({ product, collections, page }: { product: Details; collections: readonly Collection[]; page: WebsitePage }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  const { guard, requestClose } = useGuardedClose(close)
  const row = (label: string, field: WebsiteField, value: ReactNode) => ({
    label,
    value: (
      <span className="flex flex-col">
        <span>{value}</span>
        <Text as="span" size="sm" tone="muted">
          {WHERE_SHOWN[page][field]}
        </Text>
      </span>
    ),
  })
  return (
    <Card title="Details" action={<Button size="sm" onClick={() => setOpen(true)}>Edit</Button>}>
      <div className="flex flex-col gap-4">
        <Text size="sm" tone="muted">
          The text the website shows for this product, and where.
        </Text>
        <Facts
          rows={[
            row('Name', 'title', product.title),
            row('Description', 'description', orNone(product.description)),
            row('Size', 'sizeText', orNone(product.sizeText)),
            row('Type', 'productType', orNone(product.productType)),
            row('Tags', 'tags', orNone(tagsText(product.tags))),
            row('Collection', 'collection', orNone(product.collectionTitle ?? '')),
            {
              label: 'Address on the website',
              value: product.onWebsite ? (
                <TextLink href={websiteAddress(product.handle)} tone="default" external>
                  {productPath(product.handle)}
                </TextLink>
              ) : (
                productPath(product.handle)
              ),
            },
          ]}
        />
        <Text size="sm" tone="muted">
          {HELD_BY_WEBSITE[page]}
        </Text>
      </div>
      <Dialog open={open} onClose={requestClose} title="Details" width="w-[min(92vw,600px)]">
        {open && <DetailsForm product={product} collections={collections} page={page} onClose={close} guard={guard} />}
      </Dialog>
    </Card>
  )
}
