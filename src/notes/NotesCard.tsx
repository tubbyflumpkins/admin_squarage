'use client'

import { useRef, useState, type FormEvent, type SyntheticEvent } from 'react'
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

/**
 * One note's title and body, or a new note's (no `note`). A new note is added with its title, then its body is
 * saved; should the second step fail, the form carries on as that note, so Save tries the body again.
 */
function NoteForm({ note, onClose }: { note: Note | null; onClose: () => void }) {
  const [noteId, setNoteId] = useState(note?.id ?? null)
  const [title, setTitle] = useState(note?.title ?? '')
  const [content, setContent] = useState(note?.content ?? '')
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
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
      onChange={() => setArmed(false)}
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
      </DialogBody>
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
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={busy === 'save'} disabled={busy === 'delete'}>
          Save
        </Button>
      </DialogActions>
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
      <Dialog open={open !== null} onClose={close} title={open === 'new' ? 'New note' : 'Note'} width="w-[min(92vw,640px)]">
        {open !== null && <NoteForm key={open === 'new' ? 'new' : open.id} note={open === 'new' ? null : open} onClose={close} />}
      </Dialog>
    </Card>
  )
}
