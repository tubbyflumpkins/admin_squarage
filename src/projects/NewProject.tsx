'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
import { createProject } from './actions'

/** The form in the dialog, made afresh each time it opens. Saved, it lands on the new project. */
function NewProjectForm({ onClose }: { onClose: () => void }) {
  const router = useRouter()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; field?: string } | null>(null)

  async function create(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    try {
      const result = await createProject({ name })
      if (result.ok) {
        router.push(`/projects/${result.data.id}`)
        return
      }
      setFailure({ message: result.message, field: result.fields?.name })
    } catch {
      setFailure({ message: 'That did not save. Try again.' })
    }
    setBusy(false)
  }

  return (
    <form onSubmit={create}>
      <DialogBody>
        <TextField label="Name" name="name" value={name} onChange={setName} placeholder="Holiday pop-up" required autoFocus error={failure?.field} />
        {failure && <Notice tone="danger">{failure.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={busy}>
          Create
        </Button>
      </DialogActions>
    </form>
  )
}

/** The projects page's one primary button: a name, and on to the new project's page. */
export default function NewProject() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="primary" onClick={() => setOpen(true)}>
        New project
      </Button>
      <Dialog open={open} onClose={() => setOpen(false)} title="New project">
        {open && <NewProjectForm onClose={() => setOpen(false)} />}
      </Dialog>
    </>
  )
}
