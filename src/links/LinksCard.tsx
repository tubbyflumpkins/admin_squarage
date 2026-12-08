'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import LinkIcon from '@/kit/LinkIcon'
import List from '@/kit/List'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import TextLink from '@/kit/TextLink'
import { useToast } from '@/kit/Toast'
import { addLink, moveLink, removeLink, updateLink } from './actions'
import type { QuickLink } from './queries'

type Failure = { message: string; fields?: Record<string, string> }
const UNREACHABLE = 'That did not save. Try again.'

/** The form for one link, new (no `link`) or being edited, made afresh each time the dialog opens. */
function LinkForm({ link, onClose }: { link: QuickLink | null; onClose: () => void }) {
  const [name, setName] = useState(link?.name ?? '')
  const [url, setUrl] = useState(link?.url ?? '')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    let result: { ok: true } | ({ ok: false } & Failure)
    try {
      result = link ? await updateLink({ id: link.id, name, url }) : await addLink({ name, url })
    } catch {
      result = { ok: false, message: UNREACHABLE }
    }
    setBusy(false)
    if (result.ok) onClose()
    else setFailure({ message: result.message, fields: result.fields })
  }

  return (
    <form onSubmit={save}>
      <DialogBody>
        <TextField label="Name" name="name" value={name} onChange={setName} required autoFocus error={failure?.fields?.name} />
        <TextField label="Address" name="url" value={url} onChange={setUrl} placeholder="https://" required error={failure?.fields?.url} />
        {failure && <Notice tone="danger">{failure.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/** The row menu's Remove asks first, in a small dialog of its own, as an expense row's Delete does. */
function ConfirmRemove({ link, onClose }: { link: QuickLink; onClose: () => void }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  async function remove() {
    setBusy(true)
    setMessage(null)
    try {
      const result = await removeLink({ id: link.id })
      if (result.ok) return onClose()
      setMessage(result.message)
    } catch {
      setMessage(UNREACHABLE)
    }
    setBusy(false)
  }
  return (
    <>
      <DialogBody>
        <Text>{link.name}. It goes from everyone&apos;s list.</Text>
        {message && <Notice tone="danger">{message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="danger" busy={busy} onClick={() => void remove()}>
          Remove
        </Button>
      </DialogActions>
    </>
  )
}

/**
 * The studio's quick links, as a card: each its icon and name, opening in a new tab. Add one from the card's
 * button; edit, move or remove one from its row's menu. Remove asks first, since the list is everyone's, in one
 * order; a failed move shows as a toast.
 */
export default function LinksCard({ links }: { links: QuickLink[] }) {
  const toast = useToast()
  // null: closed; 'new': adding; a link: editing it
  const [editing, setEditing] = useState<QuickLink | 'new' | null>(null)
  const [removing, setRemoving] = useState<QuickLink | null>(null)

  /** Runs an action; a failure shows as a toast. */
  async function run(action: () => Promise<{ ok: true } | { ok: false; message: string }>) {
    let message: string | null
    try {
      const result = await action()
      message = result.ok ? null : result.message
    } catch {
      message = UNREACHABLE
    }
    if (message) toast.show(message, 'danger')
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
      <List
        columns={[
          {
            key: 'name',
            render: (link) => (
              <Text as="span" size="sm">
                <TextLink href={link.url} tone="default" external>
                  {link.name}
                </TextLink>
              </Text>
            ),
          },
        ]}
        rows={links}
        rowKey={(link) => link.id}
        leading={(link) => <LinkIcon src={link.faviconUrl} name={link.name} />}
        trailing={(link) => {
          const at = links.indexOf(link)
          return (
            <Menu
              label={`Link actions: ${link.name}`}
              items={[
                { label: 'Edit', onSelect: () => setEditing(link) },
                ...(at > 0 ? [{ label: 'Move up', onSelect: () => void run(() => moveLink({ id: link.id, direction: 'up' })) }] : []),
                ...(at < links.length - 1 ? [{ label: 'Move down', onSelect: () => void run(() => moveLink({ id: link.id, direction: 'down' })) }] : []),
                { label: 'Remove', onSelect: () => setRemoving(link), tone: 'danger' as const },
              ]}
            />
          )
        }}
        dense
        empty={{ title: 'No links yet.' }}
      />
      <Dialog open={editing !== null} onClose={close} title={editing === 'new' ? 'New link' : 'Link'}>
        {editing !== null && <LinkForm key={editing === 'new' ? 'new' : editing.id} link={editing === 'new' ? null : editing} onClose={close} />}
      </Dialog>
      <Dialog open={removing !== null} onClose={() => setRemoving(null)} title="Remove this link?">
        {removing && <ConfirmRemove key={removing.id} link={removing} onClose={() => setRemoving(null)} />}
      </Dialog>
    </Card>
  )
}
