'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useToast } from '@/kit/Toast'
import { deleteProject, renameProject, setProjectDone } from './actions'

const UNREACHABLE = 'That did not save. Try again.'

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

/** What deleting a project takes with it: "Its 4 tasks and 2 links go with it. Calendar events stay." */
export function deletionNote(tasks: number, links: number): string {
  const parts = [...(tasks > 0 ? [count(tasks, 'task')] : []), ...(links > 0 ? [count(links, 'link')] : [])]
  if (parts.length === 0) return 'Calendar events stay.'
  const goes = tasks + links === 1 ? 'goes' : 'go'
  return `Its ${parts.join(' and ')} ${goes} with it. Calendar events stay.`
}

/** The rename form, made afresh each time its dialog opens. */
function RenameForm({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const [text, setText] = useState(name)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; field?: string } | null>(null)

  async function save(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    try {
      const result = await renameProject({ id, name: text })
      setBusy(false)
      if (result.ok) onClose()
      else setFailure({ message: result.message, field: result.fields?.name })
    } catch {
      setBusy(false)
      setFailure({ message: UNREACHABLE })
    }
  }

  return (
    <form onSubmit={save}>
      <DialogBody>
        <TextField label="Name" name="name" value={text} onChange={setText} required autoFocus error={failure?.field} />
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
 * A project page's menu: Rename, Mark done (or Reopen) and Delete. Delete asks first and says what goes with
 * the project, from the counts the page read; done, it lands on the projects list.
 */
export default function ProjectActions({
  project,
  taskCount,
  linkCount,
}: {
  project: { id: string; name: string; done: boolean }
  taskCount: number
  linkCount: number
}) {
  const router = useRouter()
  const toast = useToast()
  const [open, setOpen] = useState<'rename' | 'delete' | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteFailure, setDeleteFailure] = useState<string | null>(null)
  const close = () => {
    setOpen(null)
    setDeleteFailure(null)
  }

  async function toggleDone() {
    let message: string | null
    try {
      const result = await setProjectDone({ id: project.id, done: !project.done })
      message = result.ok ? null : result.message
    } catch {
      message = UNREACHABLE
    }
    if (message) toast.show(message, 'danger')
  }

  async function remove() {
    setDeleting(true)
    setDeleteFailure(null)
    let message: string | null
    try {
      const result = await deleteProject({ id: project.id })
      message = result.ok ? null : result.message
    } catch {
      message = UNREACHABLE
    }
    if (message) {
      setDeleting(false)
      setDeleteFailure(message)
    } else {
      router.replace('/projects')
    }
  }

  return (
    <>
      <Menu
        label="Project actions"
        trigger={
          <span className="px-3 py-1">
            <Text as="span" size="lg" tone="muted">⋯</Text>
          </span>
        }
        items={[
          { label: 'Rename', onSelect: () => setOpen('rename') },
          { label: project.done ? 'Reopen' : 'Mark done', onSelect: () => void toggleDone() },
          { label: 'Delete', onSelect: () => setOpen('delete'), tone: 'danger' },
        ]}
      />
      <Dialog open={open === 'rename'} onClose={close} title="Rename">
        {open === 'rename' && <RenameForm id={project.id} name={project.name} onClose={close} />}
      </Dialog>
      <Dialog open={open === 'delete'} onClose={close} title="Delete this project?">
        <DialogBody>
          <Text>{deletionNote(taskCount, linkCount)}</Text>
          {deleteFailure && <Notice tone="danger">{deleteFailure}</Notice>}
        </DialogBody>
        <DialogActions>
          <Button onClick={close} disabled={deleting}>
            Cancel
          </Button>
          <Button variant="danger" busy={deleting} onClick={() => void remove()}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </>
  )
}
