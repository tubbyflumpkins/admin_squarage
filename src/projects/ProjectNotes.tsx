'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
import { saveProjectNotes } from './actions'

/**
 * A project's notes: one free-text field, saved whole with its button (busy while it saves, and only
 * pressable once something changed). Leaving with unsaved notes is not guarded.
 */
export default function ProjectNotes({ projectId, notes }: { projectId: string; notes: string }) {
  const [text, setText] = useState(notes)
  const [saved, setSaved] = useState(notes)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  async function save(e: FormEvent) {
    e.preventDefault()
    const sent = text
    setBusy(true)
    setFailure(null)
    let message: string | null
    try {
      const result = await saveProjectNotes({ id: projectId, notes: sent })
      message = result.ok ? null : (result.fields?.notes ?? result.message)
    } catch {
      message = 'That did not save. Try again.'
    }
    setBusy(false)
    if (message) setFailure(message)
    else setSaved(sent)
  }

  return (
    <Card title="Notes">
      <form onSubmit={save} className="flex flex-col gap-3">
        <TextField label="Notes" hideLabel name="notes" value={text} onChange={setText} multiline placeholder="Anything worth keeping" />
        {failure && <Notice tone="danger">{failure}</Notice>}
        <div className="flex justify-end">
          <Button size="sm" type="submit" busy={busy} disabled={text === saved}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  )
}
