import Card from '@/kit/Card'
import type { Day } from '@/kit/days'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import type { TaskRow } from '@/tasks/groups'
import TaskList from '@/tasks/TaskList'

type Option = { id: string; name: string }

/**
 * A project's to-dos, as a card: an Add task button (the task dialog, the project set), its open tasks with owner and date, and a link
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
  projectName,
}: {
  projectId: string
  /** The project's name, for the Add task dialog's Project field (a done project is on no open list). */
  projectName?: string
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
          addDefaults={{ projectId, projectName }}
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
