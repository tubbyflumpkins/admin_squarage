'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import LinkTiles from '@/kit/LinkTiles'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useToast } from '@/kit/Toast'
import { callAction, useAction } from '@/lib/useAction'
import { useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
import { addLink, moveLink, removeLink, updateLink } from './actions'
import type { QuickLink } from './queries'

/** The form for one link, new (no `link`) or being edited, made afresh each time the dialog opens. */
function LinkForm({ link, onClose }: { link: QuickLink | null; onClose: () => void }) {
  const [name, setName] = useState(link?.name ?? '')
  const [url, setUrl] = useState(link?.url ?? '')
  const save = useAction(link ? updateLink : addLink, { onDone: onClose })

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run(link ? { id: link.id, name, url } : { name, url })
  }

  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="name" value={name} onChange={setName} required autoFocus error={save.fields.name} />
        <TextField label="Address" name="url" value={url} onChange={setUrl} placeholder="https://" required error={save.fields.url} />
        {save.message && <Notice tone="danger">{save.message}</Notice>}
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

/**
 * The row menu's Remove asks first, in a small dialog of its own, as an expense row's Delete does. Once Remove
 * is pressed the dialog stays until the link is gone, so a failure shows in it.
 */
function ConfirmRemove({ link, onClose, guard }: { link: QuickLink; onClose: () => void; guard: CloseGuard }) {
  const remove = useAction(removeLink, { onDone: onClose })
  useHoldOpen(guard, remove.busy)
  return (
    <>
      <DialogBody>
        <Text>{link.name}. It goes from everyone&apos;s list.</Text>
        {remove.message && <Notice tone="danger">{remove.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={remove.busy}>
          Cancel
        </Button>
        <Button variant="danger" busy={remove.busy} onClick={() => void remove.run({ id: link.id })}>
          Remove
        </Button>
      </DialogActions>
    </>
  )
}

/**
 * The studio's quick links, as a card: a grid of tiles, each its site's icon, opening in a new tab (the name is
 * its tooltip). Add one from the card's button; edit, move earlier or later, or remove one from its tile's
 * menu. Remove asks first, since the list is everyone's, in one order; a failed move shows as a toast.
 */
export default function LinksCard({ links }: { links: QuickLink[] }) {
  const toast = useToast()
  // null: closed; 'new': adding; a link: editing it
  const [editing, setEditing] = useState<QuickLink | 'new' | null>(null)
  const [removing, setRemoving] = useState<QuickLink | null>(null)
  const stopRemoving = () => setRemoving(null)
  const removal = useGuardedClose(stopRemoving)

  /** Moves a link; a failure shows as a toast. callAction, not useAction: two moves can follow in quick succession. */
  async function move(id: string, direction: 'up' | 'down') {
    const result = await callAction(moveLink, { id, direction })
    if (!result.ok) toast.show(result.message, 'danger')
  }

  const close = () => setEditing(null)

  return (
    <Card
      title="Quick links"
      action={
        <Button size="sm" onClick={() => setEditing('new')}>
          Add link
        </Button>
      }
    >
      <LinkTiles
        tiles={links.map((link, at) => ({
          key: link.id,
          name: link.name,
          href: link.url,
          icon: link.faviconUrl,
          menu: {
            label: `Link actions: ${link.name}`,
            items: [
              { label: 'Edit', onSelect: () => setEditing(link) },
              ...(at > 0 ? [{ label: 'Move earlier', onSelect: () => void move(link.id, 'up') }] : []),
              ...(at < links.length - 1 ? [{ label: 'Move later', onSelect: () => void move(link.id, 'down') }] : []),
              { label: 'Remove', onSelect: () => setRemoving(link), tone: 'danger' as const },
            ],
          },
        }))}
        empty={{ title: 'No links yet.' }}
      />
      <Dialog open={editing !== null} onClose={close} title={editing === 'new' ? 'New link' : 'Link'}>
        {editing !== null && <LinkForm key={editing === 'new' ? 'new' : editing.id} link={editing === 'new' ? null : editing} onClose={close} />}
      </Dialog>
      <Dialog open={removing !== null} onClose={removal.requestClose} title="Remove this link?">
        {removing && <ConfirmRemove key={removing.id} link={removing} onClose={stopRemoving} guard={removal.guard} />}
      </Dialog>
    </Card>
  )
}
