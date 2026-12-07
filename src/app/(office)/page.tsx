import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import EmptyState from '@/kit/EmptyState'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Home · Squarage Admin' }

export default async function HomePage() {
  await requireSection('home')
  return (
    <>
      <PageHeader title="Home" />
      <EmptyState title="Not built yet" hint="Coming in stage 2." />
    </>
  )
}
