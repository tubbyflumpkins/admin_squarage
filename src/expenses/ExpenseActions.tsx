'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import type { Day } from '@/kit/days'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { addExpenseCategory, addPaidBy } from './actions'
import ExpenseDialog from './ExpenseDialog'

type Lookup = 'category' | 'paidBy'
const LOOKUPS = {
  category: { title: 'New category', add: addExpenseCategory },
  paidBy: { title: 'New paid by', add: addPaidBy },
}

/** A new category or paid-by name. Add-only: names are never renamed or removed here (expenses store the name). */
function LookupForm({ lookup, onClose }: { lookup: Lookup; onClose: () => void }) {
  const [name, setName] = useState('')
  const add = useAction(LOOKUPS[lookup].add, { onDone: onClose })
  function submit(e: FormEvent) {
    e.preventDefault()
    void add.run({ name })
  }
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="name" value={name} onChange={setName} required autoFocus error={add.fields.name} />
        {add.message && <Notice tone="danger">{add.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={add.busy}>
          Add
        </Button>
      </DialogActions>
    </form>
  )
}

/** The page header's actions: Add expense (the page's one primary), and a menu for a new category or paid-by. */
export default function ExpenseActions({ categories, paidBy, today }: { categories: readonly string[]; paidBy: readonly string[]; today: Day }) {
  const [adding, setAdding] = useState(false)
  const [lookup, setLookup] = useState<Lookup | null>(null)
  return (
    <>
      <Button variant="primary" onClick={() => setAdding(true)}>
        Add expense
      </Button>
      <Menu
        label="More expense actions"
        items={[
          { label: 'New category', onSelect: () => setLookup('category') },
          { label: 'New paid by', onSelect: () => setLookup('paidBy') },
        ]}
      />
      <ExpenseDialog open={adding ? 'new' : null} categories={categories} paidBy={paidBy} today={today} onClose={() => setAdding(false)} />
      <Dialog open={lookup !== null} onClose={() => setLookup(null)} title={lookup ? LOOKUPS[lookup].title : undefined}>
        {lookup && <LookupForm key={lookup} lookup={lookup} onClose={() => setLookup(null)} />}
      </Dialog>
    </>
  )
}
