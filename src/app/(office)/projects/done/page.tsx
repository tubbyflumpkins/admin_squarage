import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { dayOfInstant, formatDay, todayInStudio, type Day } from '@/kit/days'
import List from '@/kit/List'
import PageHeader from '@/kit/PageHeader'
import Tabs from '@/kit/Tabs'
import Text from '@/kit/Text'
import NewProject from '@/projects/NewProject'
import { listProjects } from '@/projects/queries'

export const metadata: Metadata = { title: 'Done projects · Squarage Admin' }

const PROJECT_TABS = [
  { label: 'Open', href: '/projects' },
  { label: 'Done', href: '/projects/done' },
]

/** "Done today", "Done Dec 5": the studio day it was marked done. */
function doneOn(doneAt: string, today: Day): string {
  const day = formatDay(dayOfInstant(new Date(doneAt)), today)
  return `Done ${day === 'Today' ? 'today' : day}`
}

export default async function DoneProjectsPage() {
  await requireSection('projects')
  const rows = await listProjects('done')
  const today = todayInStudio()
  return (
    <>
      <PageHeader title="Projects" actions={<NewProject />} />
      <div className="mb-6">
        <Tabs label="Open or done" tabs={PROJECT_TABS} current="/projects/done" />
      </div>
      <List
        columns={[
          { key: 'name', render: (row) => row.name },
          {
            key: 'done',
            align: 'right',
            render: (row) => row.doneAt && <Text as="span" size="sm" tone="muted">{doneOn(row.doneAt, today)}</Text>,
          },
          { key: 'left', align: 'right', render: (row) => row.openTasks > 0 && <Text as="span" size="sm" tone="muted" numeric>{row.openTasks} left</Text> },
        ]}
        rows={rows}
        rowKey={(row) => row.id}
        rowHref={(row) => `/projects/${row.id}`}
        empty={{ title: 'No projects done yet.' }}
      />
    </>
  )
}
