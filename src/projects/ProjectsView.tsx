import { dayOfInstant, formatDay, type Day } from '@/kit/days'
import List from '@/kit/List'
import PageHeader from '@/kit/PageHeader'
import Tabs from '@/kit/Tabs'
import Text from '@/kit/Text'
import NewProject from './NewProject'
import type { ProjectSummary } from './queries'

const PROJECT_TABS = [
  { label: 'Open', href: '/projects' },
  { label: 'Done', href: '/projects/done' },
]

/** "Done today", "Done Dec 5": the studio day it was marked done. */
function doneOn(doneAt: string, today: Day): string {
  const day = formatDay(dayOfInstant(new Date(doneAt)), today)
  return `Done ${day === 'Today' ? 'today' : day}`
}

/**
 * The Projects page, Open or Done: the header with New project, the tabs, and the list (name, the next date
 * or the day it was done, how many tasks are left). A row opens the project. No hooks: a server page renders it.
 */
export default function ProjectsView({ status, rows, today }: { status: 'open' | 'done'; rows: ProjectSummary[]; today: Day }) {
  return (
    <>
      <PageHeader title="Projects" actions={<NewProject />} />
      <div className="mb-6">
        <Tabs label="Open or done" tabs={PROJECT_TABS} current={status === 'open' ? '/projects' : '/projects/done'} />
      </div>
      <List
        columns={[
          { key: 'name', render: (row) => row.name },
          {
            key: 'when',
            align: 'right',
            render: (row) => {
              const when = status === 'done' ? row.doneAt && doneOn(row.doneAt, today) : row.nextDay && formatDay(row.nextDay, today)
              return when && <Text as="span" size="sm" tone="muted">{when}</Text>
            },
          },
          { key: 'left', align: 'right', render: (row) => row.openTasks > 0 && <Text as="span" size="sm" tone="muted" numeric>{row.openTasks} left</Text> },
        ]}
        rows={rows}
        rowKey={(row) => row.id}
        rowHref={(row) => `/projects/${row.id}`}
        empty={
          status === 'open'
            ? { title: 'No projects yet.', hint: 'A project is something you are working toward, like a pop-up.' }
            : { title: 'No projects done yet.' }
        }
      />
    </>
  )
}
