import Card from '@/kit/Card'
import type { Day } from '@/kit/days'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import type { TaskRow } from '@/tasks/groups'
import QuickAdd from '@/tasks/QuickAdd'
import TaskList from '@/tasks/TaskList'

type Option = { id: string; name: string }

/**
 * A project's to-dos, as a card: one line to add a task to it, its open tasks with owner and date, and a link
 * to the ones done. No hooks, so a server page renders it with what it read.
 */
export default function ProjectTasks({
  projectId,
  rows,
  doneCount,
  today,
  people,
  projects,
  canOpenOrders,
}: {
  projectId: string
  rows: TaskRow[]
  doneCount: number
  today: Day
  people: Option[]
  projects: Option[]
  canOpenOrders: boolean
}) {
  return (
    <Card title="To-do">
      <div className="flex flex-col gap-3">
        <QuickAdd defaults={{ projectId }} />
        <TaskList
          rows={rows}
          today={today}
          people={people}
          projects={projects}
          canOpenOrders={canOpenOrders}
          showOwner
          showProject={false}
          grouped={false}
          dense
          empty={{ title: 'Nothing to do.', hint: 'Add a task above.' }}
        />
        {doneCount > 0 && (
          <Text size="sm">
            <TextLink href={`/tasks/done?project=${encodeURIComponent(projectId)}`}>Done ({doneCount})</TextLink>
          </Text>
        )}
      </div>
    </Card>
  )
}
