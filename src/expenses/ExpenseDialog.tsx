'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import DateField from '@/kit/DateField'
import type { Day } from '@/kit/days'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import Segmented from '@/kit/Segmented'
import Select from '@/kit/Select'
import TextField from '@/kit/TextField'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { deleteExpense, saveExpense } from './actions'
import { directionOf, type Direction, type ExpenseRow } from './expense'

const DIRECTIONS = [
  { value: 'out' as const, label: 'Money out' },
  { value: 'in' as const, label: 'Money in' },
]

type Form = { day: Day | null; name: string; vendor: string; category: string | null; paidBy: string | null; cents: number | null; direction: Direction }

/** What the form starts with: a row's own values (its amount as a positive number, its stored direction), or a new one on today, money out. */
export function formOf(expense: ExpenseRow | null, today: Day): Form {
  if (expense === null) return { day: today, name: '', vendor: '', category: null, paidBy: null, cents: null, direction: 'out' }
  return {
    day: expense.day,
    name: expense.name,
    vendor: expense.vendor,
    category: expense.category,
    paidBy: expense.paidBy,
    cents: Math.abs(expense.costCents),
    direction: directionOf(expense.costCents),
  }
}

const sameForm = (a: Form, b: Form) => (Object.keys(a) as (keyof Form)[]).every((key) => a[key] === b[key])

/**
 * One expense, or a new one. A real form (the MoneyField needs it). While anything differs from what is stored,
 * closing does not close: the form says "You have unsaved changes." and offers Discard and Save. Delete takes
 * two presses.
 */
function ExpenseForm({
  expense,
  categories,
  paidBy,
  today,
  onClose,
  guard,
}: {
  expense: ExpenseRow | null
  categories: readonly string[]
  paidBy: readonly string[]
  today: Day
  onClose: () => void
  guard: CloseGuard
}) {
  const [start] = useState(() => formOf(expense, today))
  const [form, setForm] = useState(start)
  const save = useAction(saveExpense, { onDone: onClose })
  const remove = useAction(deleteExpense, { onDone: onClose })
  const changed = !sameForm(form, start)
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed, onClose })
  const set = <K extends keyof Form>(key: K) => (value: Form[K]) => {
    stopAsking()
    setForm((f) => ({ ...f, [key]: value }))
  }

  // One failure shows at a time: the latest press's
  function submit(e: FormEvent) {
    e.preventDefault()
    remove.clear()
    void save.run({
      ...(expense ? { id: expense.id } : {}),
      day: form.day,
      name: form.name,
      vendor: form.vendor,
      category: form.category,
      paidBy: form.paidBy,
      costCents: form.cents,
      direction: form.direction,
    })
  }
  function confirmDelete() {
    if (!expense) return
    save.clear()
    void remove.run({ id: expense.id })
  }

  const options = (names: readonly string[], current: string | null) =>
    // A row's own value stays choosable even if the lookup lacks it, so opening an old row never blanks it
    [...names, ...(current !== null && !names.includes(current) ? [current] : [])].map((name) => ({ value: name, label: name }))
  const fields = save.fields
  const failure = save.message ?? remove.message

  return (
    <form onSubmit={submit}>
      <DialogBody>
        <TextField label="Name" name="name" value={form.name} onChange={set('name')} required autoFocus={expense === null} error={fields?.name} />
        <TextField label="Vendor" name="vendor" value={form.vendor} onChange={set('vendor')} error={fields?.vendor} />
        <div className="grid grid-cols-2 gap-4">
          <Select label="Category" name="category" value={form.category} options={options(categories, start.category)} onChange={set('category')} required error={fields?.category} />
          <Select label="Paid by" name="paidBy" value={form.paidBy} options={options(paidBy, start.paidBy)} onChange={set('paidBy')} required error={fields?.paidBy} />
        </div>
        <Segmented label="Money out or in" options={DIRECTIONS} value={form.direction} onChange={set('direction')} />
        <div className="grid grid-cols-2 gap-4">
          <DateField label="Date" name="day" value={form.day} onChange={set('day')} required error={fields?.day} />
          <MoneyField label="Amount" name="cost" cents={form.cents} onChange={set('cents')} required error={fields?.costCents ?? fields?.direction} />
        </div>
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
          {expense && (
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

/** The expense dialog: `open` is a row, 'new', or null (closed). */
export default function ExpenseDialog({
  open,
  categories,
  paidBy,
  today,
  onClose,
}: {
  open: ExpenseRow | 'new' | null
  categories: readonly string[]
  paidBy: readonly string[]
  today: Day
  onClose: () => void
}) {
  const { guard, requestClose } = useGuardedClose(onClose)
  const title = open === null ? undefined : open === 'new' ? 'New expense' : open.name.trim() || 'Expense'
  return (
    <Dialog open={open !== null} onClose={requestClose} title={title} width="w-[min(92vw,600px)]">
      {open !== null && (
        <ExpenseForm
          key={open === 'new' ? 'new' : open.id}
          expense={open === 'new' ? null : open}
          categories={categories}
          paidBy={paidBy}
          today={today}
          onClose={onClose}
          guard={guard}
        />
      )}
    </Dialog>
  )
}
