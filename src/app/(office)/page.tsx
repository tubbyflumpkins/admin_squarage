import type { Metadata } from 'next'
import { canSee, requireSection } from '@/auth/access'
import { listCalendarItems } from '@/calendar/queries'
import SalesMonthCard from '@/home/SalesMonthCard'
import ThisWeekCard from '@/home/ThisWeekCard'
import ToBuildCard from '@/home/ToBuildCard'
import Card from '@/kit/Card'
import { endOfWeek, todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import LinksCard from '@/links/LinksCard'
import { listQuickLinks } from '@/links/queries'
import NotesCard from '@/notes/NotesCard'
import { listNotes } from '@/notes/queries'
import { monthSales } from '@/orders/numbers'
import { listPaidLines, listToBuild } from '@/orders/queries'
import { listProjectNames } from '@/projects/queries'
import { listOpenTasks, listPeople } from '@/tasks/queries'
import QuickAdd from '@/tasks/QuickAdd'
import TaskList from '@/tasks/TaskList'
import WhoSwitch from '@/tasks/WhoSwitch'

export const metadata: Metadata = { title: 'Home · Squarage Admin' }

/** How many lines the To build card shows: the next few due. */
const TO_BUILD_SHOWN = 5

/**
 * Home: the to-do list, two thirds wide (the same list as /tasks, Mine or Everyone in the address), and beside
 * it the rest of this week, the next lines to build, this month's sales, the quick links and the person's notes.
 * Everything is read at once, then drawn. To build and Sales this month are for someone who can see orders only:
 * for anyone else no order is read at all.
 */
export default async function HomePage({ searchParams }: { searchParams: Promise<{ who?: string | string[] }> }) {
  const user = await requireSection('home')
  const everyone = (await searchParams).who === 'everyone'
  const today = todayInStudio()
  // Asked before any order is read: a creator's Home runs no order query
  const seesOrders = canSee(user.role, 'orders')
  const [rows, people, projects, week, links, notes, toBuild, paidLines] = await Promise.all([
    listOpenTasks({ viewer: user.role, ...(everyone ? {} : { ownerId: user.id }) }),
    listPeople(),
    listProjectNames(),
    listCalendarItems(today, endOfWeek(today), user.role),
    listQuickLinks(),
    listNotes(user.id),
    seesOrders ? listToBuild(TO_BUILD_SHOWN) : null,
    seesOrders ? listPaidLines() : null,
  ])
  const sales = paidLines && monthSales(paidLines, today)
  return (
    <>
      <PageHeader title="Home" />
      <div className="grid grid-cols-3 items-start gap-6">
        <div className="col-span-2">
          <Card
            title={everyone ? 'Everyone’s to-do' : 'My to-do'}
            href={everyone ? '/tasks?who=everyone' : '/tasks'}
            action={<WhoSwitch who={everyone ? 'everyone' : 'mine'} path="/" />}
          >
            <div className="mb-4">
              <QuickAdd key={everyone ? 'everyone' : 'mine'} defaults={everyone ? {} : { ownerId: user.id }} />
            </div>
            <TaskList
              rows={rows}
              today={today}
              people={people}
              projects={projects}
              canOpenOrders={seesOrders}
              showOwner={everyone}
              showProject
              dense
              empty={{ title: 'Nothing to do.', hint: 'Add a task above.' }}
            />
          </Card>
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <ThisWeekCard items={week} today={today} />
          {toBuild && <ToBuildCard rows={toBuild} today={today} />}
          {sales && <SalesMonthCard revenueCents={sales.revenueCents} orders={sales.orders} today={today} />}
          <LinksCard links={links} />
          <NotesCard notes={notes} />
        </div>
      </div>
    </>
  )
}
