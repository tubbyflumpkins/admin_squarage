'use client'

import { useState } from 'react'
import Button from '@/kit/Button'
import type { Day } from '@/kit/days'
import Menu from '@/kit/Menu'
import ExpenseDialog from './ExpenseDialog'
import ExpenseLookupsDialog, { type ExpenseLookups, type LookupKind } from './ExpenseLookups'

/**
 * The page header's actions: Add expense (the page's one primary), and a menu for the categories and the
 * paid-by names, each opening the one dialog that adds, renames and removes them.
 */
export default function ExpenseActions({
  categories,
  paidBy,
  lookups,
  today,
}: {
  categories: readonly string[]
  paidBy: readonly string[]
  lookups: ExpenseLookups
  today: Day
}) {
  const [adding, setAdding] = useState(false)
  const [lookup, setLookup] = useState<LookupKind | null>(null)
  return (
    <>
      <Button variant="primary" onClick={() => setAdding(true)}>
        Add expense
      </Button>
      <Menu
        label="More expense actions"
        items={[
          { label: 'Categories', onSelect: () => setLookup('category') },
          { label: 'Paid by', onSelect: () => setLookup('paidBy') },
        ]}
      />
      <ExpenseDialog open={adding ? 'new' : null} categories={categories} paidBy={paidBy} today={today} onClose={() => setAdding(false)} />
      <ExpenseLookupsDialog kind={lookup} lookups={lookups} onClose={() => setLookup(null)} />
    </>
  )
}
