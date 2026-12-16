'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { saveProjectNotes } from './actions'

/**
 * A project's notes: one free-text field, saved whole with its button (busy while it saves, and only
 * pressable once something changed). Leaving with unsaved notes is not guarded.
 */
export default function ProjectNotes({ projectId, notes }: { projectId: string; notes: string }) {
  const [text, setText] = useState(notes)
  const [saved, setSaved] = useState(notes)
  const save = useAction(saveProjectNotes)
  // The one field is unlabelled on screen, so its own message is the one shown
  const failure = save.fields.notes ?? save.message

  async function submit(e: FormEvent) {
    e.preventDefault()
    const sent = text
    if (await save.run({ id: projectId, notes: sent })) setSaved(sent)
  }

  return (
    <Card title="Notes">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <TextField label="Notes" hideLabel name="notes" value={text} onChange={setText} multiline placeholder="Anything worth keeping" />
        {failure && <Notice tone="danger">{failure}</Notice>}
        <div className="flex justify-end">
          <Button size="sm" type="submit" busy={save.busy} disabled={text === saved}>
            Save
          </Button>
        </div>
      </form>
    </Card>
  )
}
