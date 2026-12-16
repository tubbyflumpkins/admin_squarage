'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import List from '@/kit/List'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
import type { ActionResult } from '@/lib/result'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { addNote, deleteNote, saveNote } from './actions'
import type { Note } from './queries'

/**
 * One note's title and body, or a new note's (no `note`). A new note is added with its title, then its body is
 * saved; should the second step fail, the form carries on as that note, so Save tries the body again.
 * While the title or body differs from the stored note, closing (Escape, the backdrop, the close button,
 * Cancel) does not close: the form says "You have unsaved changes." and offers Discard and Save.
 */
function NoteForm({ note, onClose, guard }: { note: Note | null; onClose: () => void; guard: CloseGuard }) {
  const [noteId, setNoteId] = useState(note?.id ?? null)
  const [title, setTitle] = useState(note?.title ?? '')
  const [content, setContent] = useState(note?.content ?? '')
  const changed = title !== (note?.title ?? '') || content !== (note?.content ?? '')
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose })

  /** Saves the note; a new one is added with its title first, then its body saved. */
  async function addOrSave(input: { id: string | null; title: string; content: string }): Promise<ActionResult> {
    if (input.id) return saveNote(input)
    const added = await addNote({ title: input.title })
    if (!added.ok) return added
    setNoteId(added.data.id)
    return input.content === '' ? { ok: true, data: undefined } : saveNote({ ...input, id: added.data.id })
  }
  const save = useAction(addOrSave, { onDone: onClose })
  const remove = useAction(deleteNote, { onDone: onClose })

  // One failure shows at a time: the latest press's
  function submit(e: FormEvent) {
    e.preventDefault()
    remove.clear()
    void save.run({ id: noteId, title, content })
  }
  function confirmDelete() {
    if (!noteId) return
    save.clear()
    void remove.run({ id: noteId })
  }
  const failure = save.message ?? remove.message

  return (
    <form onSubmit={submit} onChange={stopAsking}>
      <DialogBody>
        <TextField label="Title" name="title" value={title} onChange={setTitle} required autoFocus={noteId === null} error={save.fields.title} />
        <TextField label="Note" name="content" value={content} onChange={setContent} multiline rows={14} error={save.fields.content} />
        {failure && <Notice tone="danger">{failure}</Notice>}
        {asking && !failure && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      {asking ? (
        <DialogActions>
          <Button onClick={onClose} disabled={save.busy}>
            Discard
          </Button>
          <Button variant="primary" type="submit" busy={save.busy}>
            Save
          </Button>
        </DialogActions>
      ) : (
        <DialogActions>
          {noteId && (
            <div className="mr-auto">
              <ConfirmButton label="Delete" confirmLabel="Delete for good?" onConfirm={confirmDelete} busy={remove.busy} disabled={save.busy} />
            </div>
          )}
          <Button onClick={requestClose}>Cancel</Button>
          <Button variant="primary" type="submit" busy={save.busy} disabled={remove.busy}>
            Save
          </Button>
        </DialogActions>
      )}
    </form>
  )
}

/**
 * A person's notes, as a card: their own and the old ones with no owner, titles only, newest edit first.
 * Selecting one opens it to read, change or delete; "New note" opens an empty one.
 */
export default function NotesCard({ notes }: { notes: Note[] }) {
  // null: closed; 'new': writing a new one; a note: open
  const [open, setOpen] = useState<Note | 'new' | null>(null)
  const close = () => setOpen(null)
  // The dialog's own closes (Escape, the backdrop, its close button) ask the form first
  const { guard, requestClose } = useGuardedClose(close)
  return (
    <Card
      title="Notes"
      action={
        <Button size="sm" onClick={() => setOpen('new')}>
          New note
        </Button>
      }
    >
      <List
        columns={[{ key: 'title', render: (note) => note.title }]}
        rows={notes}
        rowKey={(note) => note.id}
        onRowSelect={setOpen}
        dense
        empty={{ title: 'No notes yet.' }}
      />
      <Dialog open={open !== null} onClose={requestClose} title={open === null ? undefined : open === 'new' ? 'New note' : open.title.trim() || 'Note'} width="w-[min(92vw,640px)]">
        {open !== null && <NoteForm key={open === 'new' ? 'new' : open.id} note={open === 'new' ? null : open} onClose={close} guard={guard} />}
      </Dialog>
    </Card>
  )
}
