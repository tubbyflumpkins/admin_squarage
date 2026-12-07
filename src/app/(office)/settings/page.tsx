import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import EmptyState from '@/kit/EmptyState'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Settings · Squarage Admin' }

export default async function SettingsPage() {
  await requireSection('settings')
  return (
    <>
      <PageHeader title="Settings" />
      <EmptyState title="Not built yet" hint="Coming in stage 2." />
    </>
  )
}
