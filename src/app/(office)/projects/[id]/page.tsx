import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { requireSection } from '@/auth/access'
import { formatDay, todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import Pill from '@/kit/Pill'
import ProjectActions from '@/projects/ProjectActions'
import ProjectLinks from '@/projects/ProjectLinks'
import ProjectNotes from '@/projects/ProjectNotes'
import ProjectTasks from '@/projects/ProjectTasks'
import { getProject, listProjectNames } from '@/projects/queries'
import { countDoneTasks, listOpenTasks, listPeople } from '@/tasks/queries'

export const metadata: Metadata = { title: 'Project · Squarage Admin' }

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  await requireSection('projects')
  const { id } = await params
  const project = await getProject(id)
  if (!project) notFound()
  const [rows, doneCount, people, projects] = await Promise.all([
    listOpenTasks({ projectId: id }),
    countDoneTasks(id),
    listPeople(),
    listProjectNames(),
  ])
  const today = todayInStudio()
  // The open tasks come by due day, none last, so the first one's is the next date. Task 6 adds events.
  const nextDay = rows[0]?.dueDay ?? null
  const done = project.doneAt !== null
  return (
    <>
      <PageHeader
        title={project.name}
        actions={
          <>
            {done && <Pill tone="green">Done</Pill>}
            <ProjectActions project={{ id, name: project.name, done }} taskCount={rows.length + doneCount} linkCount={project.links.length} />
          </>
        }
      >
        {nextDay ? formatDay(nextDay, today) : undefined}
      </PageHeader>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] items-start gap-6">
        <ProjectTasks projectId={id} rows={rows} doneCount={doneCount} today={today} people={people} projects={projects} />
        <ProjectLinks projectId={id} links={project.links} />
        <ProjectNotes projectId={id} notes={project.notes} />
      </div>
    </>
  )
}
