'use client'

import { useRouter } from 'next/navigation'
import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import List from '@/kit/List'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { addExpenseCategory, addPaidBy, removeExpenseLookup, renameExpenseLookup } from './actions'
import type { ExpenseLookup } from './queries'

export type LookupKind = 'category' | 'paidBy'
export type ExpenseLookups = { categories: ExpenseLookup[]; paidBy: ExpenseLookup[] }

const WORDS = {
  category: { title: 'Categories', newLabel: 'New category', add: addExpenseCategory, empty: 'No categories yet.' },
  paidBy: { title: 'Paid by', newLabel: 'New name', add: addPaidBy, empty: 'No names yet.' },
}

const expensesWord = (n: number) => (n === 1 ? '1 expense' : `${n} expenses`)

/** One line and Add, under the list: a new name, with no expenses yet. The line clears once it is added. */
function AddForm({ kind }: { kind: LookupKind }) {
  const [name, setName] = useState('')
  const add = useAction(WORDS[kind].add, { onDone: () => setName('') })
  function submit(e: FormEvent) {
    e.preventDefault()
    void add.run({ name })
  }
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex items-end gap-2">
        <div className="grow">
          <TextField label={WORDS[kind].newLabel} name="name" value={name} onChange={setName} required error={add.fields.name} />
        </div>
        <Button type="submit" busy={add.busy}>
          Add
        </Button>
      </div>
      {add.message && !add.fields.name && <Notice tone="danger">{add.message}</Notice>}
    </form>
  )
}

/** A new name for one; the expenses that store the old name take the new one with it. */
function RenameForm({ kind, lookup, onClose }: { kind: LookupKind; lookup: ExpenseLookup; onClose: () => void }) {
  const [name, setName] = useState(lookup.name)
  const rename = useAction(renameExpenseLookup, { onDone: onClose })
  function submit(e: FormEvent) {
    e.preventDefault()
    void rename.run({ kind, id: lookup.id, name })
  }
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="name" value={name} onChange={setName} required autoFocus error={rename.fields.name} />
        {lookup.uses > 0 && (
          <Text size="sm" tone="muted">
            {lookup.uses === 1 ? 'Its 1 expense takes the new name.' : `Its ${lookup.uses} expenses take the new name.`}
          </Text>
        )}
        {rename.message && !rename.fields.name && <Notice tone="danger">{rename.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={rename.busy}>
          Cancel
        </Button>
        <Button variant="primary" type="submit" busy={rename.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

/**
 * Removing one. Unused, it just goes. Used, it asks where its expenses go (another of the same kind), moves
 * them, then removes it, in one action.
 */
function RemoveForm({ kind, lookup, others, onClose }: { kind: LookupKind; lookup: ExpenseLookup; others: ExpenseLookup[]; onClose: () => void }) {
  const [moveToId, setMoveToId] = useState<string | null>(null)
  const router = useRouter()
  const remove = useAction(removeExpenseLookup, { onDone: onClose })
  const used = lookup.uses > 0
  // A refusal can mean the count was stale (an expense added since the page was read): the page is read again,
  // so reopening the dialog shows the count the server holds
  async function submit(e: FormEvent) {
    e.preventDefault()
    const done = await remove.run(used ? { kind, id: lookup.id, moveToId: moveToId ?? undefined } : { kind, id: lookup.id })
    if (!done) router.refresh()
  }
  return (
    <form onSubmit={(e) => void submit(e)}>
      <DialogBody>
        {!used && <Text>No expense uses it.</Text>}
        {used && others.length > 0 && (
          <Select
            label={`Move its ${expensesWord(lookup.uses)} to`}
            name="moveToId"
            value={moveToId}
            onChange={setMoveToId}
            placeholder="Pick one"
            options={others.map((o) => ({ value: o.id, label: o.name }))}
            required
            error={remove.fields.moveToId}
          />
        )}
        {used && others.length === 0 && <Text>Its {expensesWord(lookup.uses)} need another name to move to. Add one first.</Text>}
        {remove.message && !remove.fields.moveToId && <Notice tone="danger">{remove.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={remove.busy}>
          Cancel
        </Button>
        <Button variant="danger" type="submit" busy={remove.busy} disabled={used && others.length === 0}>
          {used ? 'Move and remove' : 'Remove'}
        </Button>
      </DialogActions>
    </form>
  )
}

/**
 * The one place to manage the categories or the paid-by names: each with how many expenses use it, a row menu
 * to Rename or Remove it, and a line to add one. Open while `kind` is set.
 */
export default function ExpenseLookupsDialog({ kind, lookups, onClose }: { kind: LookupKind | null; lookups: ExpenseLookups; onClose: () => void }) {
  const [renaming, setRenaming] = useState<ExpenseLookup | null>(null)
  const [removing, setRemoving] = useState<ExpenseLookup | null>(null)
  const rows = kind === null ? [] : kind === 'category' ? lookups.categories : lookups.paidBy
  return (
    <>
      <Dialog open={kind !== null} onClose={onClose} title={kind ? WORDS[kind].title : undefined} width="w-[min(92vw,520px)]">
        {kind && (
          <>
            <DialogBody>
              <List
                columns={[
                  { key: 'name', render: (row) => row.name },
                  {
                    key: 'uses',
                    align: 'right',
                    render: (row) => (
                      <Text as="span" size="sm" tone="muted" numeric>
                        {row.uses === 0 ? 'Unused' : expensesWord(row.uses)}
                      </Text>
                    ),
                  },
                ]}
                rows={rows}
                rowKey={(row) => row.id}
                trailing={(row) => (
                  <Menu
                    label={`Actions for ${row.name}`}
                    items={[
                      { label: 'Rename', onSelect: () => setRenaming(row) },
                      { label: 'Remove', tone: 'danger', onSelect: () => setRemoving(row) },
                    ]}
                  />
                )}
                dense
                empty={{ title: WORDS[kind].empty }}
              />
              <AddForm key={kind} kind={kind} />
            </DialogBody>
            <DialogActions>
              <Button onClick={onClose}>Done</Button>
            </DialogActions>
          </>
        )}
      </Dialog>
      <Dialog open={renaming !== null} onClose={() => setRenaming(null)} title={renaming ? `Rename ${renaming.name}` : undefined}>
        {kind && renaming && <RenameForm key={renaming.id} kind={kind} lookup={renaming} onClose={() => setRenaming(null)} />}
      </Dialog>
      <Dialog open={removing !== null} onClose={() => setRemoving(null)} title={removing ? `Remove ${removing.name}?` : undefined}>
        {kind && removing && (
          <RemoveForm key={removing.id} kind={kind} lookup={removing} others={rows.filter((r) => r.id !== removing.id)} onClose={() => setRemoving(null)} />
        )}
      </Dialog>
    </>
  )
}
