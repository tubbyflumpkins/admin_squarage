import type { ReactNode } from 'react'
import { formatDay, formatTime, type Day } from '@/kit/days'
import EmptyState from '@/kit/EmptyState'
import LinkCard from '@/kit/LinkCard'
import Text from '@/kit/Text'
import type { ProjectCardData } from './cards'

/** One line of a card: words on the left (cut short), a quiet note on the right. */
function Line({ words, note, late = false }: { words: string; note: string; late?: boolean }) {
  return (
    <span className="flex items-baseline justify-between gap-3">
      <span className="block min-w-0 truncate">
        <Text as="span" size="sm">
          {words}
        </Text>
      </span>
      {note && (
        <span className="shrink-0">
          <Text as="span" size="sm" tone={late ? 'danger' : 'muted'}>
            {note}
          </Text>
        </span>
      )}
    </span>
  )
}

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <span className="flex flex-col gap-1">
      <Text as="span" size="sm" tone="muted" weight="medium">
        {label}
      </Text>
      {children}
    </span>
  )
}

function eventNote(day: Day, time: string | null, today: Day): string {
  return time ? `${formatDay(day, today)}, ${formatTime(time)}` : formatDay(day, today)
}

function taskNote(task: ProjectCardData['tasks'][number], today: Day): string {
  const due = task.dueDay === null ? null : task.overdue ? `Overdue, ${formatDay(task.dueDay, today)}` : formatDay(task.dueDay, today)
  const owner = task.ownerName?.split(' ')[0] ?? null
  return [due, owner].filter(Boolean).join(' · ')
}

/**
 * The open projects as cards, three across on a desktop, two on a tablet, one on a phone. Each card is one link
 * to its project: its next events, then how many to-dos are open and the next few by due day with their owner
 * (an overdue one in red, and says so). A project with neither says "Nothing coming up." No hooks.
 */
export default function ProjectCards({ cards, today }: { cards: ProjectCardData[]; today: Day }) {
  if (cards.length === 0) return <EmptyState title="No projects yet." hint="A project is something you are working toward, like a pop-up." />
  return (
    <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2 lg:grid-cols-3">
      {cards.map((card) => (
        <LinkCard key={card.id} href={`/projects/${card.id}`} title={card.name}>
          {card.events.length === 0 && card.openTasks === 0 && (
            <Text size="sm" tone="muted">
              Nothing coming up.
            </Text>
          )}
          {card.events.length > 0 && (
            <Section label="Coming up">
              {card.events.map((event) => (
                <Line key={event.id} words={event.title} note={eventNote(event.day, event.time, today)} />
              ))}
            </Section>
          )}
          {card.openTasks > 0 && (
            <Section label={card.openTasks === 1 ? '1 to-do' : `${card.openTasks} to-dos`}>
              {card.tasks.map((task) => (
                <Line key={task.id} words={task.title} note={taskNote(task, today)} late={task.overdue} />
              ))}
            </Section>
          )}
        </LinkCard>
      ))}
    </div>
  )
}
