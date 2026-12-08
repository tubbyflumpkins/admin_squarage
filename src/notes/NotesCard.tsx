'use client'

import { useEffect, useRef, useState, type FormEvent, type MutableRefObject, type SyntheticEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import List from '@/kit/List'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
import { addNote, deleteNote, saveNote } from './actions'
import type { Note } from './queries'

type Failure = { message: string; fields?: Record<string, string> }
type Result = { ok: true } | ({ ok: false } & Failure)
const UNREACHABLE: Failure = { message: 'That did not save. Try again.' }

/** Asked when the dialog would close: true means the form kept it open (it has unsaved changes and now says so). */
type CloseGuard = MutableRefObject<(() => boolean) | null>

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
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [asking, setAsking] = useState(false)
  const changed = title !== (note?.title ?? '') || content !== (note?.content ?? '')
  useEffect(() => {
    guard.current = () => {
      if (!changed) return false
      setArmed(false)
      setAsking(true)
      return true
    }
    return () => {
      guard.current = null
    }
  }, [changed, guard])
  const requestClose = () => {
    if (!guard.current?.()) onClose()
  }
  // Delete takes two presses: the first arms it ("Delete for good?"), anything else in the dialog disarms it
  const [armed, setArmed] = useState(false)
  const deleteBox = useRef<HTMLDivElement>(null)
  const disarmUnlessDelete = (e: SyntheticEvent) => {
    if (armed && !(e.target instanceof Node && deleteBox.current?.contains(e.target))) setArmed(false)
  }

  async function run(which: 'save' | 'delete', action: () => Promise<Result>) {
    setBusy(which)
    setFailure(null)
    let result: Result
    try {
      result = await action()
    } catch {
      result = { ok: false, ...UNREACHABLE }
    }
    setBusy(null)
    if (result.ok) onClose()
    else setFailure({ message: result.message, fields: result.fields })
  }

  async function addThenSave(): Promise<Result> {
    const added = await addNote({ title })
    if (!added.ok) return added
    setNoteId(added.data.id)
    return content === '' ? { ok: true } : saveNote({ id: added.data.id, title, content })
  }

  function save(e: FormEvent) {
    e.preventDefault()
    void run('save', () => (noteId ? saveNote({ id: noteId, title, content }) : addThenSave()))
  }

  return (
    <form
      onSubmit={save}
      onChange={() => {
        setArmed(false)
        setAsking(false)
      }}
      onPointerDown={disarmUnlessDelete}
      onFocus={disarmUnlessDelete}
      onKeyDown={(e) => {
        // Escape first puts Delete back; only then does it close the dialog
        if (armed && e.key === 'Escape') {
          e.stopPropagation()
          setArmed(false)
        }
      }}
    >
      <DialogBody>
        <TextField label="Title" name="title" value={title} onChange={setTitle} required autoFocus={noteId === null} error={failure?.fields?.title} />
        <TextField label="Note" name="content" value={content} onChange={setContent} multiline rows={14} error={failure?.fields?.content} />
        {failure && <Notice tone="danger">{failure.message}</Notice>}
        {asking && !failure && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      {asking ? (
        <DialogActions>
          <Button onClick={onClose} disabled={busy === 'save'}>
            Discard
          </Button>
          <Button variant="primary" type="submit" busy={busy === 'save'}>
            Save
          </Button>
        </DialogActions>
      ) : (
        <DialogActions>
          {noteId && (
            <div ref={deleteBox} className="mr-auto">
              <Button
                variant="danger"
                busy={busy === 'delete'}
                disabled={busy === 'save'}
                onClick={() => (armed ? void run('delete', () => deleteNote({ id: noteId })) : setArmed(true))}
              >
                {armed ? 'Delete for good?' : 'Delete'}
              </Button>
            </div>
          )}
          <Button onClick={requestClose}>Cancel</Button>
          <Button variant="primary" type="submit" busy={busy === 'save'} disabled={busy === 'delete'}>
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
  const guard: CloseGuard = useRef(null)
  const close = () => setOpen(null)
  // The dialog's own closes (Escape, the backdrop, its close button) ask the form first
  const requestClose = () => {
    if (!guard.current?.()) close()
  }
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
