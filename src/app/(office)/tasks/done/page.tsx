import type { Metadata } from 'next'
import { canSee, requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import Tabs from '@/kit/Tabs'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { listProjectNames } from '@/projects/queries'
import { listDoneTasks, listPeople } from '@/tasks/queries'
import TaskList from '@/tasks/TaskList'

const TASK_TABS = [
  { label: 'Open', href: '/tasks' },
  { label: 'Done', href: '/tasks/done' },
]

export const metadata: Metadata = { title: 'Done · Squarage Admin' }

export default async function DoneTasksPage({ searchParams }: { searchParams: Promise<{ project?: string | string[] }> }) {
  const user = await requireSection('home')
  const project = (await searchParams).project
  const projectId = typeof project === 'string' && project ? project : undefined
  const [rows, people, projects] = await Promise.all([listDoneTasks({ viewer: user.role, projectId }), listPeople(), listProjectNames()])
  return (
    <>
      <PageHeader title="To-do">
        {projectId && (
          <Text as="span">
            One project only. <TextLink href="/tasks/done">Show all</TextLink>
          </Text>
        )}
      </PageHeader>
      <div className="mb-6">
        <Tabs label="Open or done" tabs={TASK_TABS} current="/tasks/done" />
      </div>
      <TaskList
        rows={rows}
        today={todayInStudio()}
        people={people}
        projects={projects}
        canOpenOrders={canSee(user.role, 'orders')}
        grouped={false}
        showOwner
        showProject
        empty={{ title: 'Nothing done yet.' }}
      />
    </>
  )
}
