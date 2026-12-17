import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { canSee, requireSection } from '@/auth/access'
import { confirmationLine } from '@/mail/states'
import { readConfirmation } from '@/mail/queries'
import { listCollections, listPickable } from '@/catalog/queries'
import { formatDay, todayInStudio } from '@/kit/days'
import Card from '@/kit/Card'
import Text from '@/kit/Text'
import PageHeader from '@/kit/PageHeader'
import Pill from '@/kit/Pill'
import CustomerCard from '@/orders/CustomerCard'
import ItemsCard from '@/orders/ItemsCard'
import MoneyCard from '@/orders/MoneyCard'
import { orderLabel } from '@/orders/order'
import OrderActions from '@/orders/OrderActions'
import { getOrder } from '@/orders/queries'
import { STATUS_LABELS, STATUS_TONES, orderStatus } from '@/orders/rules'
import PayLinkCard from '@/payments/PayLinkCard'
import { payLinkOf } from '@/payments/queries'
import { stripeHolds } from '@/payments/rules'
import { payments, paymentsMode } from '@/payments/stripe'
import ProjectLinks from '@/projects/ProjectLinks'
import ProjectNotes from '@/projects/ProjectNotes'
import ProjectTasks from '@/projects/ProjectTasks'
import { getProject, listProjectNames } from '@/projects/queries'
import { getStripeSettings } from '@/settings/queries'
import OrderShippingCard from '@/shipping/OrderShippingCard'
import { getOrderShipping } from '@/shipping/shipQueries'
import { countDoneTasks, listOpenTasks, listPeople } from '@/tasks/queries'

export const metadata: Metadata = { title: 'Order · Squarage Admin' }

/**
 * One order: a project page with the customer, the lines and the money on top. Under them its project's
 * to-dos, links and notes (the project is the order's, and shows nowhere else). The Items card's picker gets the
 * catalog as plain data (listPickable: titles, prices and photo addresses, never a photo) and the collection
 * titles: the catalog's two reads this page makes, guarded by this page's `orders`. Under the money, the
 * payment link: its whole address is read here on its own (payLinkOf, on the site's own base), only with
 * Stripe connected, and handed to the card alone; the token is on no shared type.
 */
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSection('orders')
  const { id } = await params
  const order = await getOrder(id)
  if (!order) notFound()
  const today = todayInStudio()
  const connected = payments() !== null
  const [project, rows, doneCount, people, projects, pickable, collections, stripeSettings, payLink, confirmation, shipping] = await Promise.all([
    getProject(order.projectId),
    listOpenTasks({ viewer: user.role, projectId: order.projectId }),
    countDoneTasks(order.projectId),
    listPeople(),
    listProjectNames(),
    listPickable(),
    listCollections(),
    getStripeSettings(),
    connected ? payLinkOf(order.id) : null,
    // A read that fails leaves the order standing: the line is simply not there
    readConfirmation(order.id).catch(() => null),
    // The Shipping card's own read: one that fails leaves the order standing, and the card says it could not be read
    getOrderShipping(order.id).catch(() => null),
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
            {order.shipState && !order.cancelled && <Pill tone={order.shipState === 'delivered' ? 'green' : 'blue'}>{order.shipState === 'delivered' ? 'Arrived' : 'Shipped'}</Pill>}
            <OrderActions
              orderId={order.id}
              paid={order.paidDay !== null}
              cancelled={order.cancelled}
              stripeHolds={stripeHolds(order)}
              clearing={order.paymentPendingAt !== null}
              stripeWaiting={order.stripePaymentWaiting}
            />
          </>
        }
      >
        Placed {formatDay(order.placedDay, today)}
      </PageHeader>
      <div className="mb-6 grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,1fr)] items-start gap-6">
        <CustomerCard customer={order} addressIsData={shipping?.shipTo != null} confirmation={confirmationLine(confirmation, new Date())} />
        <ItemsCard
          orderId={order.id}
          items={order.items}
          paid={order.paidDay !== null}
          cancelled={order.cancelled}
          products={pickable}
          collections={collections.map((collection) => collection.title)}
        />
        <div className="flex flex-col gap-6">
          <MoneyCard order={order} today={today} />
          <PayLinkCard
            order={order}
            tax={stripeSettings.tax}
            address={payLink}
            connected={connected}
            testMode={paymentsMode() === 'test'}
            today={today}
          />
        </div>
      </div>
      {order.paidDay !== null && (
        <div className="mb-6">
          {shipping ? (
            <OrderShippingCard view={shipping} today={today} />
          ) : (
            <Card title="Shipping">
              <Text size="sm" tone="muted">
                Shipping could not be read. Reload to try again.
              </Text>
            </Card>
          )}
        </div>
      )}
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
