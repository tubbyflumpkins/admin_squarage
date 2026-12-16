'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { saveOptionNames } from './actions'
import { MAX_OPTIONS } from './rules'

/**
 * The option names: each renamed in place (no variant changes), one added at the end with what it is for the
 * variants there are, or one removed on its own (every variant loses that value; refused when two would then be
 * alike). Remove takes two presses, and is only offered while nothing else has changed, so it is never mixed
 * with a rename. Reordering is not offered.
 */
function OptionsForm({ productId, stored, onClose, guard }: { productId: string; stored: readonly string[]; onClose: () => void; guard: CloseGuard }) {
  const [names, setNames] = useState<string[]>(() => [...stored])
  const [adding, setAdding] = useState(false)
  const [newName, setNewName] = useState('')
  const [fill, setFill] = useState('')
  const save = useAction(saveOptionNames, { onDone: onClose })
  const remove = useAction(saveOptionNames, { onDone: onClose })
  const [removing, setRemoving] = useState<number | null>(null)
  const changed = adding || names.some((name, at) => name !== stored[at])
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose })
  const edit = (change: () => void) => {
    stopAsking()
    change()
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    remove.clear()
    void save.run(adding ? { id: productId, names: [...names, newName], fill } : { id: productId, names })
  }
  function removeAt(at: number) {
    save.clear()
    setRemoving(at)
    void remove.run({ id: productId, names: stored.filter((_, i) => i !== at) })
  }

  const failure = save.fields.names ?? save.message ?? remove.message
  const busy = save.busy || remove.busy
  return (
    <form onSubmit={submit}>
      <DialogBody>
        {names.length === 0 && !adding && <Text tone="muted">No options yet. A product with none has one price.</Text>}
        {names.map((name, at) => (
          <div key={at} className="flex items-end gap-2">
            <div className="grow">
              <TextField label={`Option ${at + 1}`} name={`name-${at}`} value={name} onChange={(text) => edit(() => setNames((all) => all.map((n, i) => (i === at ? text : n))))} required />
            </div>
            <ConfirmButton
              label={`Remove ${stored[at]}`}
              confirmLabel="Remove for good?"
              onConfirm={() => removeAt(at)}
              busy={remove.busy && removing === at}
              disabled={changed || save.busy || (remove.busy && removing !== at)}
            />
          </div>
        ))}
        {adding ? (
          <>
            <TextField label={`Option ${names.length + 1}`} name="newName" value={newName} onChange={(text) => edit(() => setNewName(text))} placeholder="Size" required autoFocus />
            <TextField label="What is it for the ones you have?" name="fill" value={fill} onChange={(text) => edit(() => setFill(text))} placeholder="Standard" required error={save.fields.fill} />
          </>
        ) : (
          names.length < MAX_OPTIONS && (
            <div>
              <Button size="sm" onClick={() => edit(() => setAdding(true))} disabled={busy}>
                Add an option
              </Button>
            </div>
          )
        )}
        {failure && <Notice tone="danger">{failure}</Notice>}
        {asking && !failure && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      <DialogActions>
        {asking ? (
          <Button onClick={onClose} disabled={busy}>
            Discard
          </Button>
        ) : (
          <Button onClick={requestClose}>Cancel</Button>
        )}
        <Button variant="primary" type="submit" busy={save.busy} disabled={remove.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/** The Options dialog: open while `open`, made afresh each time from the names as stored. */
export default function OptionsDialog({ productId, optionNames, open, onClose }: { productId: string; optionNames: readonly string[]; open: boolean; onClose: () => void }) {
  const { guard, requestClose } = useGuardedClose(onClose)
  return (
    <Dialog open={open} onClose={requestClose} title="Options" width="w-[min(92vw,520px)]">
      {open && <OptionsForm productId={productId} stored={optionNames} onClose={onClose} guard={guard} />}
    </Dialog>
  )
}
