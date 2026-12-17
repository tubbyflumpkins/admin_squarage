import { dayOfInstant, formatDay, type Day } from '@/kit/days'
import List from '@/kit/List'
import PageHeader from '@/kit/PageHeader'
import Tabs from '@/kit/Tabs'
import Text from '@/kit/Text'
import type { ProjectCardData } from './cards'
import NewProject from './NewProject'
import ProjectCards from './ProjectCards'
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
 * The Projects page, Open or Done: the header with New project, the tabs, then Open's projects as cards (their
 * coming events and open to-dos, `ProjectCards`) or Done's as a compact list (name, the day it was done). A card
 * or row opens the project. No hooks: a server page renders it.
 */
export default function ProjectsView(
  props: { status: 'open'; cards: ProjectCardData[]; today: Day } | { status: 'done'; rows: ProjectSummary[]; today: Day },
) {
  const { status, today } = props
  return (
    <>
      <PageHeader title="Projects" actions={<NewProject />} />
      <div className="mb-6">
        <Tabs label="Open or done" tabs={PROJECT_TABS} current={status === 'open' ? '/projects' : '/projects/done'} />
      </div>
      {props.status === 'open' ? <ProjectCards cards={props.cards} today={today} /> : <DoneList rows={props.rows} today={today} />}
    </>
  )
}

/** Done projects, newest first: the name, the day it was done, any tasks still left. */
function DoneList({ rows, today }: { rows: ProjectSummary[]; today: Day }) {
  return (
    <List
      columns={[
        { key: 'name', render: (row) => row.name },
        {
          key: 'when',
          align: 'right',
          render: (row) =>
            row.doneAt && (
              <Text as="span" size="sm" tone="muted">
                {doneOn(row.doneAt, today)}
              </Text>
            ),
        },
        {
          key: 'left',
          align: 'right',
          render: (row) =>
            row.openTasks > 0 && (
              <Text as="span" size="sm" tone="muted" numeric>
                {row.openTasks} left
              </Text>
            ),
        },
      ]}
      rows={rows}
      rowKey={(row) => row.id}
      rowHref={(row) => `/projects/${row.id}`}
      empty={{ title: 'No projects done yet.' }}
    />
  )
}
