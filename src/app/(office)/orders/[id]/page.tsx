import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { requireSection } from '@/auth/access'
import { confirmationLine } from '@/mail/states'
import { readConfirmation } from '@/mail/queries'
import { listCollections, listPickable } from '@/catalog/queries'
import { formatDay, todayInStudio } from '@/kit/days'
import Card from '@/kit/Card'
import Notice from '@/kit/Notice'
import PageHeader from '@/kit/PageHeader'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import CustomerCard from '@/orders/CustomerCard'
import { MONEY_LABELS, MONEY_TONES, moneyMarkOf } from '@/orders/list'
import { orderNumber } from '@/orders/order'
import OrderActions from '@/orders/OrderActions'
import { getOrder } from '@/orders/queries'
import ReceiptCard from '@/orders/ReceiptCard'
import StatusCard from '@/orders/StatusCard'
import { otherToDos } from '@/orders/todos'
import { payLinkOf } from '@/payments/queries'
import { stripeHolds } from '@/payments/rules'
import { payments, paymentsMode } from '@/payments/stripe'
import { getStripeSettings } from '@/settings/queries'
import OrderShippingCard from '@/shipping/OrderShippingCard'
import { getOrderShipping } from '@/shipping/shipQueries'
import { listOpenTasks } from '@/tasks/queries'

export const metadata: Metadata = { title: 'Order · Squarage Admin' }

/**
 * One order, read like a receipt. On top where it stands, its steps in a row (pressed to move it). Under that
 * the customer, with one Edit for every field and the address, and the receipt, with one Edit for every line,
 * shipping and tax; under the receipt's total its money and, while it is not paid, its payment link. Then the
 * Shipping card, only for an order that ships (or one that still holds a live shipment from when it did): a
 * pickup or a local delivery is all in the steps. A cancelled order has no steps.
 *
 * The order's project still holds its build to-dos, but the page shows no to-do list, links or notes. An open
 * to-do in it that is not a line's build task (the ones Stripe's webhook adds for a person) is said in one line
 * at the top, with the way to To-dos.
 *
 * The receipt's picker gets the catalog as plain data (listPickable: titles, prices and photo addresses, never a
 * photo) and the collection titles: the catalog's two reads this page makes, guarded by this page's `orders`.
 * The payment link's whole address is read here on its own (payLinkOf, on the site's own base), only with
 * Stripe connected, and handed to the receipt alone; the token is on no shared type.
 */
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSection('orders')
  const { id } = await params
  const order = await getOrder(id)
  if (!order) notFound()
  const today = todayInStudio()
  const connected = payments() !== null
  const [open, pickable, collections, stripeSettings, payLink, confirmation, shipping] = await Promise.all([
    listOpenTasks({ viewer: user.role, projectId: order.projectId }),
    listPickable(),
    listCollections(),
    getStripeSettings(),
    connected ? payLinkOf(order.id) : null,
    // A read that fails leaves the order standing: the line is simply not there
    readConfirmation(order.id).catch(() => null),
    // The Shipping card's own read: one that fails leaves the order standing, and the card says it could not be read
    getOrderShipping(order.id).catch(() => null),
  ])
  const money = moneyMarkOf(order)
  const todo = otherToDos(order.items, open)
  // A pickup or a local delivery has no Shipping card, unless it still holds a live shipment from when it shipped
  const ships = order.paidDay !== null && (order.delivery === 'shipping' || (shipping !== null && shipping.liveCount > 0))
  return (
    <>
      <PageHeader
        title={`Order ${orderNumber(order.number)}`}
        actions={
          <>
            {order.cancelled && <Pill tone="neutral">Cancelled</Pill>}
            {/* A cancelled order that was never paid says Cancelled alone */}
            {!(order.cancelled && money === 'unpaid') && <Pill tone={MONEY_TONES[money]}>{MONEY_LABELS[money]}</Pill>}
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
        {order.channel.trim() !== '' && ` · ${order.channel}`}
      </PageHeader>
      <div className="flex flex-col gap-6">
        {todo.titles.length > 0 && (
          <Notice tone={todo.stripe ? 'danger' : 'neutral'}>
            {todo.stripe ? 'Stripe needs you. ' : 'Still to do. '}
            {todo.titles.join('. ')}. <TextLink href="/tasks">Open To-dos</TextLink>
          </Notice>
        )}
        {!order.cancelled && <StatusCard order={{ ...order, hasEmail: order.customerEmail.trim() !== '' }} today={today} />}
        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-6">
          <CustomerCard customer={order} confirmation={confirmationLine(confirmation, new Date())} />
          <ReceiptCard
            order={order}
            today={today}
            products={pickable}
            collections={collections.map((collection) => collection.title)}
            payLink={{ connected, testMode: paymentsMode() === 'test', tax: stripeSettings.tax, address: payLink }}
          />
        </div>
        {ships &&
          (shipping ? (
            <OrderShippingCard view={shipping} today={today} />
          ) : (
            <Card title="Shipping">
              <Text size="sm" tone="muted">
                Shipping could not be read. Reload to try again.
              </Text>
            </Card>
          ))}
      </div>
    </>
  )
}
