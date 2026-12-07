import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import EmptyState from '@/kit/EmptyState'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Expenses · Squarage Admin' }

export default async function ExpensesPage() {
  await requireSection('expenses')
  return (
    <>
      <PageHeader title="Expenses" />
      <EmptyState title="Not built yet" hint="Coming in stage 2." />
    </>
  )
}
