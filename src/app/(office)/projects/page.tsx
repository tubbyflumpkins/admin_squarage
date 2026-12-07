import type { Metadata } from 'next'
import { requireSection } from '@/auth/access'
import { formatDay, todayInStudio } from '@/kit/days'
import List from '@/kit/List'
import PageHeader from '@/kit/PageHeader'
import Tabs from '@/kit/Tabs'
import Text from '@/kit/Text'
import NewProject from '@/projects/NewProject'
import { listProjects } from '@/projects/queries'

export const metadata: Metadata = { title: 'Projects · Squarage Admin' }

const PROJECT_TABS = [
  { label: 'Open', href: '/projects' },
  { label: 'Done', href: '/projects/done' },
]

export default async function ProjectsPage() {
  await requireSection('projects')
  const rows = await listProjects('open')
  const today = todayInStudio()
  return (
    <>
      <PageHeader title="Projects" actions={<NewProject />} />
      <div className="mb-6">
        <Tabs label="Open or done" tabs={PROJECT_TABS} current="/projects" />
      </div>
      <List
        columns={[
          { key: 'name', render: (row) => row.name },
          { key: 'next', align: 'right', render: (row) => row.nextDay && <Text as="span" size="sm" tone="muted">{formatDay(row.nextDay, today)}</Text> },
          { key: 'left', align: 'right', render: (row) => row.openTasks > 0 && <Text as="span" size="sm" tone="muted" numeric>{row.openTasks} left</Text> },
        ]}
        rows={rows}
        rowKey={(row) => row.id}
        rowHref={(row) => `/projects/${row.id}`}
        empty={{ title: 'No projects yet.', hint: 'A project is something you are working toward, like a pop-up.' }}
      />
    </>
  )
}
