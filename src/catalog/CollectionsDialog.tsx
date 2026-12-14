'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import List from '@/kit/List'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useToast } from '@/kit/Toast'
import { callAction, useAction } from '@/lib/useAction'
import { useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
import { deleteCollection, moveCollection, saveCollection } from './actions'
import type { Collection } from './catalog'
import { slugOf } from './rules'

/** The add row under the list: a title, its handle made from it. Saved, the row empties for the next one. */
function AddCollection() {
  const [title, setTitle] = useState('')
  const add = useAction(saveCollection, { onDone: () => setTitle('') })

  function submit(e: FormEvent) {
    e.preventDefault()
    void add.run({ title, handle: slugOf(title) })
  }
  // The row has no address field: a name of only symbols makes an empty one, so say what to change in the name
  const handleError = add.fields.handle && slugOf(title) === '' ? 'Use letters or numbers in the name.' : add.fields.handle

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      {/* The label is for a screen reader, so the field and its button are the same height and stay level */}
      <div className="flex items-start gap-2">
        <div className="grow">
          <TextField
            label="New collection"
            hideLabel
            name="title"
            value={title}
            onChange={(text) => {
              add.clear()
              setTitle(text)
            }}
            placeholder="New collection"
            required
            error={add.fields.title ?? handleError}
          />
        </div>
        <Button type="submit" busy={add.busy}>
          Add
        </Button>
      </div>
      {add.message && !add.fields.title && !add.fields.handle && <Notice tone="danger">{add.message}</Notice>}
    </form>
  )
}

/** A collection's name and handle, made afresh each time its dialog opens. */
function RenameForm({ collection, onClose }: { collection: Collection; onClose: () => void }) {
  const [title, setTitle] = useState(collection.title)
  const [handle, setHandle] = useState(collection.handle)
  const save = useAction(saveCollection, { onDone: onClose })

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ id: collection.id, title, handle })
  }

  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="title" value={title} onChange={setTitle} required autoFocus error={save.fields.title} />
        <TextField label="Address on the website" name="handle" value={handle} onChange={setHandle} required error={save.fields.handle} />
        {save.message && !save.fields.title && !save.fields.handle && <Notice tone="danger">{save.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={save.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/** Delete asks first. Once pressed the dialog stays until the collection is gone, so a refusal (it has products) shows in it. */
function ConfirmDelete({ collection, onClose, guard }: { collection: Collection; onClose: () => void; guard: CloseGuard }) {
  const remove = useAction(deleteCollection, { onDone: onClose })
  useHoldOpen(guard, remove.busy)
  return (
    <>
      <DialogBody>
        <Text>{collection.title}. Only a collection with no products in it can go.</Text>
        {remove.message && <Notice tone="danger">{remove.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={remove.busy}>
          Cancel
        </Button>
        <Button variant="danger" busy={remove.busy} onClick={() => void remove.run({ id: collection.id })}>
          Delete
        </Button>
      </DialogActions>
    </>
  )
}

/**
 * The Products page's quiet Collections button and its dialog: the collections in their order (the order of the
 * page's tabs), each with a menu to rename, move earlier or later, or delete it, and a row to add one.
 */
export default function CollectionsDialog({ collections }: { collections: readonly Collection[] }) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState<Collection | null>(null)
  const [deleting, setDeleting] = useState<Collection | null>(null)
  const stopDeleting = () => setDeleting(null)
  const removal = useGuardedClose(stopDeleting)

  /** callAction, not useAction: two moves can follow in quick succession. A failure shows as a toast. */
  async function move(id: string, direction: 'up' | 'down') {
    const result = await callAction(moveCollection, { id, direction })
    if (!result.ok) toast.show(result.message, 'danger')
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>Collections</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="Collections" width="w-[min(92vw,520px)]">
        <DialogBody>
          <List
            columns={[
              { key: 'title', render: (c: Collection) => c.title },
              { key: 'handle', render: (c: Collection) => <Text as="span" size="sm" tone="muted">{c.handle}</Text> },
            ]}
            rows={[...collections]}
            rowKey={(c) => c.id}
            trailing={(c) => {
              const at = collections.findIndex((other) => other.id === c.id)
              return (
                <Menu
                  label={`Collection actions: ${c.title}`}
                  items={[
                    { label: 'Rename', onSelect: () => setRenaming(c) },
                    ...(at > 0 ? [{ label: 'Move earlier', onSelect: () => void move(c.id, 'up') }] : []),
                    ...(at < collections.length - 1 ? [{ label: 'Move later', onSelect: () => void move(c.id, 'down') }] : []),
                    { label: 'Delete', onSelect: () => setDeleting(c), tone: 'danger' as const },
                  ]}
                />
              )
            }}
            empty={{ title: 'No collections yet.' }}
          />
          <AddCollection />
        </DialogBody>
        <DialogActions>
          <Button onClick={() => setOpen(false)}>Done</Button>
        </DialogActions>
      </Dialog>
      <Dialog open={renaming !== null} onClose={() => setRenaming(null)} title="Collection">
        {renaming && <RenameForm key={renaming.id} collection={renaming} onClose={() => setRenaming(null)} />}
      </Dialog>
      <Dialog open={deleting !== null} onClose={removal.requestClose} title="Delete this collection?">
        {deleting && <ConfirmDelete key={deleting.id} collection={deleting} onClose={stopDeleting} guard={removal.guard} />}
      </Dialog>
    </>
  )
}
