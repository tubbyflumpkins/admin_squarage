import { compareDays, type Day } from '@/kit/days'
import type { TaskRow } from '@/tasks/groups'

/** How many coming events, and how many open to-dos, a project's card names. */
export const CARD_EVENTS = 3
export const CARD_TASKS = 3

export type CardEvent = {
  id: string
  title: string
  day: Day
  time: string | null
}
export type CardTask = {
  id: string
  title: string
  dueDay: Day | null
  ownerName: string | null
  overdue: boolean
}

/** What a project's card on the Projects page shows. */
export type ProjectCardData = {
  id: string
  name: string
  /** Its next calendar events, each once, by day: at most `CARD_EVENTS`. */
  events: CardEvent[]
  /** How many of its tasks are open. */
  openTasks: number
  /** Its next open tasks by due day (none last), then title: at most `CARD_TASKS`; overdue ones marked. */
  tasks: CardTask[]
}

/**
 * Each project's card, in the order the projects came (the list's: by next date, then name). `tasks` are the
 * open tasks (`listOpenTasks`, already by due day, nulls last, then title) and `events` the coming ones
 * (`listUpcomingEvents`, each once, by day): both for every project, sorted out here. Pure.
 */
export function projectCards(
  projects: readonly { id: string; name: string; openTasks: number }[],
  tasks: readonly TaskRow[],
  events: readonly (CardEvent & { projectId: string | null })[],
  today: Day,
): ProjectCardData[] {
  return projects.map((project) => ({
    id: project.id,
    name: project.name,
    events: events
      .filter((e) => e.projectId === project.id)
      .slice(0, CARD_EVENTS)
      .map(({ id, title, day, time }) => ({ id, title, day, time })),
    openTasks: project.openTasks,
    tasks: tasks
      .filter((t) => t.projectId === project.id)
      .slice(0, CARD_TASKS)
      .map((t) => ({
        id: t.id,
        title: t.title,
        dueDay: t.dueDay,
        ownerName: t.ownerName,
        overdue: t.dueDay !== null && compareDays(t.dueDay, today) < 0,
      })),
  }))
}
