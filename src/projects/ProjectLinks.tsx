'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import List from '@/kit/List'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import TextLink from '@/kit/TextLink'
import { useToast } from '@/kit/Toast'
import { addProjectLink, removeProjectLink, updateProjectLink } from './actions'

export type ProjectLink = { id: string; label: string; url: string }

type Failure = { message: string; fields?: Record<string, string> }
const UNREACHABLE: Failure = { message: 'That did not save. Try again.' }

/** The form for one link, new (no `link`) or being edited, made afresh each time the dialog opens. */
function LinkForm({ projectId, link, onClose }: { projectId: string; link: ProjectLink | null; onClose: () => void }) {
  const [label, setLabel] = useState(link?.label ?? '')
  const [url, setUrl] = useState(link?.url ?? '')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<Failure | null>(null)

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    let result: { ok: true } | ({ ok: false } & Failure)
    try {
      result = link ? await updateProjectLink({ id: link.id, label, url }) : await addProjectLink({ projectId, label, url })
    } catch {
      result = { ok: false, ...UNREACHABLE }
    }
    setBusy(false)
    if (result.ok) onClose()
    else setFailure({ message: result.message, fields: result.fields })
  }

  return (
    <form onSubmit={save}>
      <DialogBody>
        <TextField label="Label" name="label" value={label} onChange={setLabel} required autoFocus error={failure?.fields?.label} />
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

/**
 * A project's links, as a card: each opens its address in a new tab. Add one from the card's button; edit or
 * remove one from its row's menu. A removed link leaves at once and comes back with a toast if that failed.
 */
export default function ProjectLinks({ projectId, links }: { projectId: string; links: ProjectLink[] }) {
  const toast = useToast()
  // null: closed; 'new': adding; a link: editing it
  const [editing, setEditing] = useState<ProjectLink | 'new' | null>(null)
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set())

  function setRemovingOne(id: string, on: boolean) {
    setRemoving((now) => {
      const next = new Set(now)
      if (on) next.add(id)
      else next.delete(id)
      return next
    })
  }

  async function remove(link: ProjectLink) {
    setRemovingOne(link.id, true)
    let message: string | null
    try {
      const result = await removeProjectLink({ id: link.id })
      message = result.ok ? null : result.message
    } catch {
      message = 'That did not save. Try again.'
    }
    if (message) {
      setRemovingOne(link.id, false)
      toast.show(message, 'danger')
    }
  }

  const close = () => setEditing(null)

  return (
    <Card
      title="Links"
      action={
        <Button size="sm" onClick={() => setEditing('new')}>
          Add link
        </Button>
      }
    >
      <List
        columns={[
          {
            key: 'label',
            render: (link) => (
              <Text as="span">
                <TextLink href={link.url} tone="default" external>
                  {link.label}
                </TextLink>
              </Text>
            ),
          },
        ]}
        rows={links.filter((link) => !removing.has(link.id))}
        rowKey={(link) => link.id}
        trailing={(link) => (
          <Menu
            label={`Link actions: ${link.label}`}
            trigger={
              <span className="px-2">
                <Text as="span" tone="muted">⋯</Text>
              </span>
            }
            items={[
              { label: 'Edit', onSelect: () => setEditing(link) },
              { label: 'Remove', onSelect: () => void remove(link), tone: 'danger' },
            ]}
          />
        )}
        dense
        empty={{ title: 'No links yet.' }}
      />
      <Dialog open={editing !== null} onClose={close} title={editing === 'new' ? 'New link' : 'Link'}>
        {editing !== null && (
          <LinkForm key={editing === 'new' ? 'new' : editing.id} projectId={projectId} link={editing === 'new' ? null : editing} onClose={close} />
        )}
      </Dialog>
    </Card>
  )
}
