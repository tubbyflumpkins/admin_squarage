import type { Metadata } from 'next'
import { canSee, requireSection } from '@/auth/access'
import { todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import Tabs from '@/kit/Tabs'
import { listProjectNames } from '@/projects/queries'
import { listOpenTasks, listPeople } from '@/tasks/queries'
import QuickAdd from '@/tasks/QuickAdd'
import TaskList from '@/tasks/TaskList'
import WhoSwitch from '@/tasks/WhoSwitch'

export const metadata: Metadata = { title: 'To-do · Squarage Admin' }

const TASK_TABS = [
  { label: 'Open', href: '/tasks' },
  { label: 'Done', href: '/tasks/done' },
]

export default async function TasksPage({ searchParams }: { searchParams: Promise<{ who?: string | string[] }> }) {
  const user = await requireSection('home')
  const everyone = (await searchParams).who === 'everyone'
  const [rows, people, projects] = await Promise.all([
    listOpenTasks({ viewer: user.role, ...(everyone ? {} : { ownerId: user.id }) }),
    listPeople(),
    listProjectNames(),
  ])
  return (
    <>
      <PageHeader title="To-do" />
      <div className="mb-6 flex items-center justify-between gap-4">
        <Tabs label="Open or done" tabs={TASK_TABS} current="/tasks" />
        <WhoSwitch who={everyone ? 'everyone' : 'mine'} path="/tasks" />
      </div>
      <div className="mb-6">
        <QuickAdd key={everyone ? 'everyone' : 'mine'} defaults={everyone ? {} : { ownerId: user.id }} />
      </div>
      <TaskList
        rows={rows}
        today={todayInStudio()}
        people={people}
        projects={projects}
        canOpenOrders={canSee(user.role, 'orders')}
        showOwner={everyone}
        showProject
        empty={{ title: 'Nothing to do.', hint: 'Add a task above.' }}
      />
    </>
  )
}
