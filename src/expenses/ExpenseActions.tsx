'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import type { Day } from '@/kit/days'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Menu from '@/kit/Menu'
import Notice from '@/kit/Notice'
import TextField from '@/kit/TextField'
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
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ message: string; field?: string } | null>(null)
  async function add(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setFailure(null)
    try {
      const result = await LOOKUPS[lookup].add({ name })
      if (result.ok) return onClose()
      setFailure({ message: result.message, field: result.fields?.name })
    } catch {
      setFailure({ message: 'That did not save. Try again.' })
    }
    setBusy(false)
  }
  return (
    <form onSubmit={add}>
      <DialogBody>
        <TextField label="Name" name="name" value={name} onChange={setName} required autoFocus error={failure?.field} />
        {failure && <Notice tone="danger">{failure.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={busy}>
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
