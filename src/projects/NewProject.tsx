'use client'

import { useRouter } from 'next/navigation'
import { useState, useTransition, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { createProject } from './actions'

/** The form in the dialog, made afresh each time it opens. Saved, it lands on the new project. */
function NewProjectForm({ onClose }: { onClose: () => void }) {
  const router = useRouter()
  const [name, setName] = useState('')
  // Created, it stays busy until the new project's page has replaced this one
  const [leaving, startLeaving] = useTransition()
  const create = useAction(createProject, { onDone: ({ id }) => startLeaving(() => router.push(`/projects/${id}`)) })

  function submit(e: FormEvent) {
    e.preventDefault()
    void create.run({ name })
  }

  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="name" value={name} onChange={setName} placeholder="Holiday pop-up" required autoFocus error={create.fields.name} />
        {create.message && <Notice tone="danger">{create.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={create.busy || leaving}>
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
