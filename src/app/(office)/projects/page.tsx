import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import { listProjects } from '@/projects/queries'
import ProjectsView from '@/projects/ProjectsView'

export const metadata: Metadata = { title: 'Projects · Squarage Admin' }

export default async function ProjectsPage() {
  await requireSection('projects')
  return <ProjectsView status="open" rows={await listProjects('open')} today={todayInStudio()} />
}
