import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { requireSection } from '@/auth/access'
import { readOrderMail } from '@/mail/queries'
import { emailLine, mailStanding, RECEIPT_SENT_WORDS } from '@/mail/states'
import { listCollections, listPickable } from '@/catalog/queries'
import { formatDay, todayInStudio } from '@/kit/days'
import Card from '@/kit/Card'
import Notice from '@/kit/Notice'
import PageHeader from '@/kit/PageHeader'
import Pill from '@/kit/Pill'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { refundedAll } from '@/orders/customer'
import CustomerCard from '@/orders/CustomerCard'
import { MONEY_LABELS, MONEY_TONES, moneyMarkOf } from '@/orders/list'
import { orderNumber } from '@/orders/order'
import OrderActions from '@/orders/OrderActions'
import { getOrder, getReceiptLink } from '@/orders/queries'
import ReceiptCard from '@/orders/ReceiptCard'
import ReceiptLinkCard from '@/orders/ReceiptLinkCard'
import type { ReceiptLink } from '@/orders/receiptLink'
import StatusCard from '@/orders/StatusCard'
import { stepEmailOf } from '@/orders/steps'
import { otherToDos } from '@/orders/todos'
import { payLinkOf, refundedDayOf } from '@/payments/queries'
import { stripeHolds } from '@/payments/rules'
import { payments, paymentsMode } from '@/payments/stripe'
import { getStripeSettings } from '@/settings/queries'
import OrderShippingCard from '@/shipping/OrderShippingCard'
import { getOrderShipping } from '@/shipping/shipQueries'
import { listOpenTasks } from '@/tasks/queries'

// The function limit, in seconds, for this page and the server actions called from it (Next takes an action's limit
// from the page segment it is called from). Buying a label reads the rate and the shipment (15 s each), buys (45 s)
// and lists the labels (15 s) at Shippo (src/shipping/shippo.ts), which can pass 60: the `buying` row is written
// first, so a cut leaves it for Check again (the buy rule). A pay link closes a Stripe session (10 s and one retry),
// an email press sends once (Resend, 10 s). 60 is the most a Vercel project not on Fluid compute may set; with Fluid
// confirmed, 120 would cover the whole buy (docs/go-live-checklist.md).
export const maxDuration = 60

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
 *
 * Under the customer, the Receipt link card: the address of the order's own page on the website, read on its
 * own the same way (getReceiptLink), with Copy link and Email the receipt, and what the order has mailed about
 * itself so far. The Status card offers the email about the step the order is at. No step mails by itself:
 * each of these is one press, and each shows in the Emails tab.
 */
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSection('orders')
  const { id } = await params
  const order = await getOrder(id)
  if (!order) notFound()
  const today = todayInStudio()
  const connected = payments() !== null
  const [open, pickable, collections, stripeSettings, payLink, mail, receiptLink, shipping, refundedDay] = await Promise.all([
    listOpenTasks({ viewer: user.role, projectId: order.projectId }),
    listPickable(),
    listCollections(),
    getStripeSettings(),
    connected ? payLinkOf(order.id) : null,
    // A read that fails leaves the order standing: the lines are simply not there, and no email is offered
    readOrderMail(order.id).catch(() => null),
    getReceiptLink(order.id).catch((): ReceiptLink => ({ address: null, why: 'no_link' })),
    // The Shipping card's own read: one that fails leaves the order standing, and the card says it could not be read
    getOrderShipping(order.id).catch(() => null),
    // When its last refund was recorded, for the Receipt card's line: asked only of an order Stripe refunded, and one that fails leaves the amount alone
    order.paidVia === 'stripe' && (order.refundedCents ?? 0) > 0 ? refundedDayOf(order.id).catch(() => null) : null,
  ])
  const money = moneyMarkOf(order)
  const todo = otherToDos(order.items, open)
  // A pickup or a local delivery has no Shipping card, unless it still holds a live shipment from when it shipped
  const now = new Date()
  const hasEmail = order.customerEmail.trim() !== ''
  const mailOf = (kind: string) => mail?.find((row) => row.kind === kind) ?? null
  // An order cancelled, or refunded in full, is mailed nothing more: the sender would refuse it
  const mayEmail = mail !== null && !order.cancelled && !refundedAll({ paidDay: order.paidDay, paidVia: order.paidVia, paidCents: order.stripePaidCents, refundedCents: order.refundedCents })
  const stepEmail = stepEmailOf(order.step)
  const stepMail = mayEmail && stepEmail !== null ? { kind: stepEmail, ...mailStanding('Customer email', mailOf(stepEmail), now) } : null
  const sent = [emailLine('Confirmation', mailOf('confirmation'), now), emailLine('Receipt', mailOf('receipt'), now, RECEIPT_SENT_WORDS)].filter((line) => line !== null)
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
        {!order.cancelled && <StatusCard order={{ ...order, hasEmail }} today={today} mail={stepMail} />}
        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-start gap-6">
          <div className="flex flex-col gap-6">
            <CustomerCard customer={order} />
            <ReceiptLinkCard orderId={order.id} link={receiptLink} hasEmail={hasEmail} mayEmail={mayEmail} sent={sent} />
          </div>
          <ReceiptCard
            order={order}
            today={today}
            products={pickable}
            collections={collections.map((collection) => collection.title)}
            payLink={{ connected, testMode: paymentsMode() === 'test', tax: stripeSettings.tax, address: payLink }}
            refundedDay={refundedDay}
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
