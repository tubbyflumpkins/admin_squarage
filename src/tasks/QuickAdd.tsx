'use client'

import { useState, type FormEvent } from 'react'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
import { callAction } from '@/lib/useAction'
import { addTask } from './actions'

/**
 * One line and Enter adds a task, with the owner and project of the place it is typed in. The line clears at
 * once, ready for the next; if the task did not save, its words come back and a Notice says why. It calls
 * through `callAction`, not `useAction`: a second task typed while the first saves is added too.
 */
export default function QuickAdd({ defaults }: { defaults: { ownerId?: string; projectId?: string } }) {
  const [title, setTitle] = useState('')
  const [failure, setFailure] = useState<string | null>(null)

  async function add(e: FormEvent) {
    e.preventDefault()
    const typed = title
    if (!typed.trim()) return
    setTitle('')
    setFailure(null)
    const result = await callAction(addTask, { title: typed, ownerId: defaults.ownerId, projectId: defaults.projectId })
    if (!result.ok) {
      // The one line marks no field, so a field's own message is the one shown
      const message = Object.values(result.fields ?? {})[0] ?? result.message
      setTitle((now) => (now === '' ? typed : now))
      setFailure(message)
    }
  }

  return (
    <form onSubmit={add} className="flex flex-col gap-2">
      <TextField label="New task" hideLabel name="title" placeholder="Add a task and press Enter" value={title} onChange={setTitle} />
      {failure && <Notice tone="danger">{failure}</Notice>}
    </form>
  )
}
