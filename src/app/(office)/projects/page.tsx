import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import EmptyState from '@/kit/EmptyState'
import PageHeader from '@/kit/PageHeader'

export const metadata: Metadata = { title: 'Projects · Squarage Admin' }

export default async function ProjectsPage() {
  await requireSection('projects')
  return (
    <>
      <PageHeader title="Projects" />
      <EmptyState title="Not built yet" hint="Coming in stage 2." />
    </>
  )
}
