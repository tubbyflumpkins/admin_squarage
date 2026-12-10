'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import { formatDay, type Day } from '@/kit/days'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import List from '@/kit/List'
import Menu from '@/kit/Menu'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import { useAction } from '@/lib/useAction'
import { useGuardedClose, useHoldOpen, type CloseGuard } from '@/lib/useCloseGuard'
import { deleteExpense } from './actions'
import Amount from './Amount'
import ExpenseDialog from './ExpenseDialog'
import type { ExpenseRow } from './expense'

/**
 * The row menu's Delete asks first, in a small dialog of its own. Once Delete is pressed the dialog stays until
 * the expense is gone, so a failure shows in it.
 */
function ConfirmDelete({ expense, today, onClose, guard }: { expense: ExpenseRow; today: Day; onClose: () => void; guard: CloseGuard }) {
  const remove = useAction(deleteExpense, { onDone: onClose })
  useHoldOpen(guard, remove.busy)
  return (
    <>
      <DialogBody>
        <Text>
          {expense.name}, {formatMoney(Math.abs(expense.costCents), { cents: 'always' })}
          {expense.day ? `, ${formatDay(expense.day, today)}` : ''}. It is gone for good.
        </Text>
        {remove.message && <Notice tone="danger">{remove.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose} disabled={remove.busy}>
          Cancel
        </Button>
        <Button variant="danger" busy={remove.busy} onClick={() => void remove.run({ id: expense.id })}>
          Delete
        </Button>
      </DialogActions>
    </>
  )
}

/**
 * The expenses a filter shows: date, name, vendor, category, who paid, the amount. A row opens it in the
 * dialog; its menu holds Delete, which asks first.
 */
export default function ExpenseList({
  rows,
  categories,
  paidBy,
  today,
}: {
  rows: readonly ExpenseRow[]
  categories: readonly string[]
  paidBy: readonly string[]
  today: Day
}) {
  const [open, setOpen] = useState<ExpenseRow | null>(null)
  const [deleting, setDeleting] = useState<ExpenseRow | null>(null)
  const stopDeleting = () => setDeleting(null)
  const deletion = useGuardedClose(stopDeleting)
  return (
    <>
      <List
        columns={[
          {
            key: 'day',
            header: 'Date',
            width: 'max-content',
            // The row's button is named by this cell: the expense's name first, then its date
            render: (row) => (
              <>
                <span className="sr-only">{row.name},</span>{' '}
                <Text as="span" size="sm" tone="muted" numeric>
                  {row.day ? formatDay(row.day, today) : 'No date'}
                </Text>
              </>
            ),
          },
          { key: 'name', header: 'Name', width: '2fr', render: (row) => row.name },
          { key: 'vendor', header: 'Vendor', width: '1fr', render: (row) => <Text as="span" size="sm" tone="muted">{row.vendor}</Text> },
          { key: 'category', header: 'Category', render: (row) => <Text as="span" size="sm">{row.category}</Text> },
          { key: 'paidBy', header: 'Paid by', render: (row) => <Text as="span" size="sm">{row.paidBy}</Text> },
          { key: 'cost', header: 'Amount', align: 'right', render: (row) => <Amount costCents={row.costCents} /> },
        ]}
        rows={rows}
        rowKey={(row) => row.id}
        onRowSelect={setOpen}
        trailing={(row) => <Menu label={`Actions for ${row.name}`} items={[{ label: 'Delete', tone: 'danger', onSelect: () => setDeleting(row) }]} />}
        showHeader
        empty={{ title: 'No expenses here.', hint: 'Try another month, or add one.' }}
      />
      <ExpenseDialog open={open} categories={categories} paidBy={paidBy} today={today} onClose={() => setOpen(null)} />
      <Dialog open={deleting !== null} onClose={deletion.requestClose} title="Delete this expense?">
        {deleting && <ConfirmDelete key={deleting.id} expense={deleting} today={today} onClose={stopDeleting} guard={deletion.guard} />}
      </Dialog>
    </>
  )
}
