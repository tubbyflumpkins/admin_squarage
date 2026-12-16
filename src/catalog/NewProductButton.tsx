'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { createProduct } from './actions'
import type { Collection } from './catalog'
import DesignPicker, { PICKER_WIDTH } from './DesignPicker'
import { kindLabel, type DesignRef } from './designs'

/**
 * The name a design offers a new product: a preset's labs name. A saved design offers none: its name may be a
 * customer's, and must not become a product's public name by default.
 */
function offeredName(design: DesignRef | null): string {
  return design?.kind === 'preset' ? design.name : ''
}

/**
 * The two steps, made afresh each time the dialog opens: the labs design (or none), then the name and the
 * collection, with Back. Created, it lands on the new product's page.
 */
function NewProductFlow({
  collections,
  collectionId,
  designs,
  onClose,
}: {
  collections: readonly Collection[]
  collectionId: string | null
  designs: readonly DesignRef[]
  onClose: () => void
}) {
  const router = useRouter()
  const [step, setStep] = useState<'design' | 'details'>('design')
  const [design, setDesign] = useState<DesignRef | null>(null)
  const [title, setTitle] = useState('')
  // The name the last design offered: replaced when another design is picked, unless it was typed over
  const [offered, setOffered] = useState('')
  const [collection, setCollection] = useState(collectionId)
  // Created, it stays busy until the product's page has replaced this one
  const [leaving, startLeaving] = useTransition()
  const create = useAction(createProduct, { onDone: ({ id }) => startLeaving(() => router.push(`/products/${id}`)) })

  function use(chosen: DesignRef | null) {
    const name = offeredName(chosen)
    if (title.trim() === '' || title === offered) setTitle(name)
    setOffered(name)
    setDesign(chosen)
    create.clear()
    setStep('details')
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void create.run({ title, collectionId: collection, designId: design?.id ?? null })
  }

  if (step === 'design') {
    return <DesignPicker designs={designs} initial={design?.id ?? null} primaryLabel={() => 'Next'} onUse={use} onCancel={onClose} />
  }
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <Text size="sm" tone="muted">
          {design ? `Made from ${design.name} (${kindLabel(design.kind).toLowerCase()}).` : 'No labs design.'}
        </Text>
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
        <Button onClick={() => setStep('design')} disabled={create.busy || leaving}>
          Back
        </Button>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={create.busy || leaving}>
          Add
        </Button>
      </DialogActions>
    </form>
  )
}

/**
 * The Products page's one primary button: a labs design or none, then a name (a preset's labs name, to start)
 * and a collection (the tab's own, to start), then on to the new product's page.
 */
export default function NewProductButton({
  collections,
  collectionId,
  designs,
}: {
  collections: readonly Collection[]
  collectionId: string | null
  designs: readonly DesignRef[]
}) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        Add product
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="New product" width={PICKER_WIDTH}>
        {open && <NewProductFlow collections={collections} collectionId={collectionId} designs={designs} onClose={() => setOpen(false)} />}
      </Dialog>
    </>
  )
}
