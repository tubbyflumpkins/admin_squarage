import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'
import { canSee, requireSection } from '@/auth/access'
import { listUpcomingEvents } from '@/calendar/queries'
import { compareDays, formatDay, todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import Pill from '@/kit/Pill'
import ProjectActions from '@/projects/ProjectActions'
import ProjectEvents from '@/projects/ProjectEvents'
import ProjectLinks from '@/projects/ProjectLinks'
import ProjectNotes from '@/projects/ProjectNotes'
import ProjectTasks from '@/projects/ProjectTasks'
import { getProject, listProjectNames } from '@/projects/queries'
import { countDoneTasks, listOpenTasks, listPeople } from '@/tasks/queries'

export const metadata: Metadata = { title: 'Project · Squarage Admin' }

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSection('projects')
  const { id } = await params
  const project = await getProject(id)
  if (!project) notFound()
  // An order's project is shown on its order's page, to whoever can see orders; to anyone else it is not here
  if (project.orderId !== null) {
    if (canSee(user.role, 'orders')) redirect(`/orders/${project.orderId}`)
    notFound()
  }
  const today = todayInStudio()
  const [rows, doneCount, people, projects, upcoming] = await Promise.all([
    listOpenTasks({ viewer: user.role, projectId: id }),
    countDoneTasks(id),
    listPeople(),
    listProjectNames(),
    listUpcomingEvents({ viewer: user.role, projectId: id, from: today, limit: 5 }),
  ])
  // The open tasks come by due day, none last, and the events by day: the earlier of the two firsts is the next date
  const taskDay = rows[0]?.dueDay ?? null
  const eventDay = upcoming[0]?.day ?? null
  const nextDay = taskDay === null ? eventDay : eventDay === null || compareDays(taskDay, eventDay) <= 0 ? taskDay : eventDay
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
        <ProjectTasks projectId={id} projectName={project.name} rows={rows} doneCount={doneCount} today={today} people={people} projects={projects} canOpenOrders={canSee(user.role, 'orders')} />
        <div className="flex flex-col gap-6">
          <ProjectEvents rows={upcoming} today={today} />
          <ProjectLinks projectId={id} links={project.links} />
        </div>
        <ProjectNotes projectId={id} notes={project.notes} />
      </div>
    </>
  )
}
