import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { listUpcomingEvents } from '@/calendar/queries'
import { todayInStudio } from '@/kit/days'
import { projectCards } from '@/projects/cards'
import { listProjects } from '@/projects/queries'
import ProjectsView from '@/projects/ProjectsView'
import { listOpenTasks } from '@/tasks/queries'

export const metadata: Metadata = { title: 'Projects · Squarage Admin' }

/** The open projects as cards: each with its coming events and its next open to-dos, read once for them all. */
export default async function ProjectsPage() {
  const user = await requireSection('projects')
  const today = todayInStudio()
  const [projects, tasks, events] = await Promise.all([
    listProjects('open'),
    listOpenTasks({ viewer: user.role }),
    listUpcomingEvents({ viewer: user.role, from: today }),
  ])
  return <ProjectsView status="open" cards={projectCards(projects, tasks, events, today)} today={today} />
}
