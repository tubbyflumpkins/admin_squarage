'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useToast } from '@/kit/Toast'
import { callAction, useAction } from '@/lib/useAction'
import { deleteProject, renameProject, setProjectDone } from './actions'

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
  const rename = useAction(renameProject, { onDone: onClose })

  function save(e: FormEvent) {
    e.preventDefault()
    void rename.run({ id, name: text })
  }

  return (
    <form onSubmit={save}>
      <DialogBody>
        <TextField label="Name" name="name" value={text} onChange={setText} required autoFocus error={rename.fields.name} />
        {rename.message && <Notice tone="danger">{rename.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={rename.busy}>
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
  // Deleted, it stays busy until the projects list has replaced the page
  const [leaving, startLeaving] = useTransition()
  const remove = useAction(deleteProject, { onDone: () => startLeaving(() => router.replace('/projects')) })
  const deleting = remove.busy || leaving
  const close = () => {
    setOpen(null)
    remove.clear()
  }
  // Once Delete is pressed the dialog stays until the project is gone, so a failure shows in it
  const closeUnlessDeleting = () => {
    if (!deleting) close()
  }

  async function toggleDone() {
    const result = await callAction(setProjectDone, { id: project.id, done: !project.done })
    if (!result.ok) toast.show(result.message, 'danger')
  }

  return (
    <>
      <Menu
        label="Project actions"
        items={[
          { label: 'Rename', onSelect: () => setOpen('rename') },
          { label: project.done ? 'Reopen' : 'Mark done', onSelect: () => void toggleDone() },
          { label: 'Delete', onSelect: () => setOpen('delete'), tone: 'danger' },
        ]}
      />
      <Dialog open={open === 'rename'} onClose={close} title="Rename">
        {open === 'rename' && <RenameForm id={project.id} name={project.name} onClose={close} />}
      </Dialog>
      <Dialog open={open === 'delete'} onClose={closeUnlessDeleting} title="Delete this project?">
        <DialogBody>
          <Text>{deletionNote(taskCount, linkCount)}</Text>
          {remove.message && <Notice tone="danger">{remove.message}</Notice>}
        </DialogBody>
        <DialogActions>
          <Button onClick={close} disabled={deleting}>
            Cancel
          </Button>
          <Button variant="danger" busy={deleting} onClick={() => void remove.run({ id: project.id })}>
            Delete
          </Button>
        </DialogActions>
      </Dialog>
    </>
  )
}
