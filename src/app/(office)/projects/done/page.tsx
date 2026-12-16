import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import { listProjects } from '@/projects/queries'
import ProjectsView from '@/projects/ProjectsView'

export const metadata: Metadata = { title: 'Done projects · Squarage Admin' }

export default async function DoneProjectsPage() {
  await requireSection('projects')
  return <ProjectsView status="done" rows={await listProjects('done')} today={todayInStudio()} />
}
