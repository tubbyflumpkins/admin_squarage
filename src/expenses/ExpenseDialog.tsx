'use client'

import { useEffect, useRef, useState, type FormEvent, type MutableRefObject, type SyntheticEvent } from 'react'
import Button from '@/kit/Button'
import DateField from '@/kit/DateField'
import type { Day } from '@/kit/days'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import MoneyField from '@/kit/MoneyField'
import Notice from '@/kit/Notice'
import Segmented from '@/kit/Segmented'
import Select from '@/kit/Select'
import TextField from '@/kit/TextField'
import { deleteExpense, saveExpense } from './actions'
import { directionOf, type Direction, type ExpenseRow } from './expense'

type Failure = { message: string; fields?: Record<string, string> }
type Result = { ok: true } | ({ ok: false } & Failure)
const UNREACHABLE: Failure = { message: 'That did not save. Try again.' }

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

/** Asked when the dialog would close: true means the form kept it open (it has unsaved changes and now says so). */
type CloseGuard = MutableRefObject<(() => boolean) | null>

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
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)
  const [failure, setFailure] = useState<Failure | null>(null)
  const [asking, setAsking] = useState(false)
  const [armed, setArmed] = useState(false)
  const changed = !sameForm(form, start)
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
  const set = <K extends keyof Form>(key: K) => (value: Form[K]) => {
    setArmed(false)
    setAsking(false)
    setForm((f) => ({ ...f, [key]: value }))
  }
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

  function save(e: FormEvent) {
    e.preventDefault()
    void run('save', () =>
      saveExpense({
        ...(expense ? { id: expense.id } : {}),
        day: form.day,
        name: form.name,
        vendor: form.vendor,
        category: form.category,
        paidBy: form.paidBy,
        costCents: form.cents,
        direction: form.direction,
      }),
    )
  }

  const options = (names: readonly string[], current: string | null) =>
    // A row's own value stays choosable even if the lookup lacks it, so opening an old row never blanks it
    [...names, ...(current !== null && !names.includes(current) ? [current] : [])].map((name) => ({ value: name, label: name }))
  const fields = failure?.fields

  return (
    <form
      onSubmit={save}
      onPointerDown={disarmUnlessDelete}
      onFocus={disarmUnlessDelete}
      onKeyDown={(e) => {
        if (armed && e.key === 'Escape') {
          e.stopPropagation()
          setArmed(false)
        }
      }}
    >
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
          {expense && (
            <div ref={deleteBox} className="mr-auto">
              <Button
                variant="danger"
                busy={busy === 'delete'}
                disabled={busy === 'save'}
                onClick={() => (armed ? void run('delete', () => deleteExpense({ id: expense.id })) : setArmed(true))}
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
  const guard: CloseGuard = useRef(null)
  const requestClose = () => {
    if (!guard.current?.()) onClose()
  }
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
