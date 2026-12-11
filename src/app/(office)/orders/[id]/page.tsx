import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { canSee, requireSection } from '@/auth/access'
import { formatDay, todayInStudio } from '@/kit/days'
import PageHeader from '@/kit/PageHeader'
import Pill from '@/kit/Pill'
import CustomerCard from '@/orders/CustomerCard'
import ItemsCard from '@/orders/ItemsCard'
import MoneyCard from '@/orders/MoneyCard'
import { orderLabel } from '@/orders/order'
import OrderActions from '@/orders/OrderActions'
import { getOrder } from '@/orders/queries'
import { STATUS_LABELS, STATUS_TONES, orderStatus } from '@/orders/rules'
import ProjectLinks from '@/projects/ProjectLinks'
import ProjectNotes from '@/projects/ProjectNotes'
import ProjectTasks from '@/projects/ProjectTasks'
import { getProject, listProjectNames } from '@/projects/queries'
import { countDoneTasks, listOpenTasks, listPeople } from '@/tasks/queries'

export const metadata: Metadata = { title: 'Order · Squarage Admin' }

/**
 * One order: a project page with the customer, the lines and the money on top. Under them its project's
 * to-dos, links and notes (the project is the order's, and shows nowhere else).
 */
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSection('orders')
  const { id } = await params
  const order = await getOrder(id)
  if (!order) notFound()
  const today = todayInStudio()
  const [project, rows, doneCount, people, projects] = await Promise.all([
    getProject(order.projectId),
    listOpenTasks({ viewer: user.role, projectId: order.projectId }),
    countDoneTasks(order.projectId),
    listPeople(),
    listProjectNames(),
  ])
  if (!project) notFound()
  const status = orderStatus(order)
  return (
    <>
      <PageHeader
        title={orderLabel(order.number, order.customerName)}
        actions={
          <>
            <Pill tone={STATUS_TONES[status]}>{STATUS_LABELS[status]}</Pill>
            <OrderActions orderId={order.id} paid={order.paidDay !== null} cancelled={order.cancelled} />
          </>
        }
      >
        Placed {formatDay(order.placedDay, today)}
      </PageHeader>
      <div className="mb-6 grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] items-start gap-6">
        <CustomerCard customer={order} />
        <ItemsCard orderId={order.id} items={order.items} paid={order.paidDay !== null} cancelled={order.cancelled} />
        <MoneyCard order={order} today={today} />
      </div>
      <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] items-start gap-6">
        <ProjectTasks
          projectId={order.projectId}
          rows={rows}
          doneCount={doneCount}
          today={today}
          people={people}
          projects={projects}
          canOpenOrders={canSee(user.role, 'orders')}
        />
        <ProjectLinks projectId={order.projectId} links={project.links} />
        <ProjectNotes projectId={order.projectId} notes={project.notes} />
      </div>
    </>
  )
}
