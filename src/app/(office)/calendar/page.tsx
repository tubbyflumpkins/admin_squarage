import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import EmptyState from '@/kit/EmptyState'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Calendar · Squarage Admin' }

export default async function CalendarPage() {
  await requireSection('calendar')
  return (
    <>
      <PageHeader title="Calendar" />
      <EmptyState title="Not built yet" hint="Coming in stage 2." />
    </>
  )
}
