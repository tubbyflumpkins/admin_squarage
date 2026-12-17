import type { ReactNode } from 'react'
import Card from '@/kit/Card'
import Logo from '@/kit/Logo'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import PageHeader from '@/kit/PageHeader'
import Receipt from '@/kit/Receipt'
import Text from '@/kit/Text'
import TextLink from '@/kit/TextLink'
import { orderNumber } from '@/orders/order'
import ConfirmingRefresh from './ConfirmingRefresh'
import type { PayNote } from './payment'
import { PAY_CLEARING, PAY_CLOSED, PAY_CONFIRMING, PAY_PAID, PAY_REFUNDED, PAY_RETRY, PAY_SHOW_FORM, TAX_AT_CHECKOUT } from './payWords'
import type { PayView } from './view'

// The customer's page (/pay/[token]): the studio's tiles, the order, and under it Stripe's payment form (the page
// hands it in as `form`: PayForm, which only the route's page imports). Outside the office: no bar, no session.
// Server-safe (no hooks): the page, its not-found and its error boundary all draw it. It shows nothing of the
// customer: a link can be forwarded. Phone first: one column, narrow enough for 390 px. While it says a payment is
// being confirmed, and in no other state, it draws ConfirmingRefresh, which asks the server again by itself.

const money = (cents: number) => formatMoney(cents, { cents: 'always' })

/**
 * The frame of every customer page: the tiles above one card, narrow enough for a phone, centred on a desktop.
 * `after`: what sits under the card on the page's own background (the payment form, branded to match it).
 */
export function PayFrame({ title, children, after }: { title: string; children: ReactNode; after?: ReactNode }) {
  return (
    <main className="flex min-h-screen justify-center px-4 py-10 sm:py-16">
      <div className="flex w-full max-w-md flex-col gap-8">
        <div className="flex justify-center">
          <Logo instanceId="pay" still word="Squarage" />
        </div>
        <Card>
          <PageHeader title={title} />
          <div className="flex flex-col gap-5">{children}</div>
        </Card>
        {after}
      </div>
    </main>
  )
}

/** True when the page says the payment is being confirmed: back from Stripe (`?note=back`) while the order holds a session. */
const confirming = (view: Extract<PayView, { state: 'open' }>, note: PayNote | null) => note === 'back' && view.sessionStored

/** An open order: what it comes to, and either the confirming note or (an old `?note=retry`) the try-again words. */
function OpenOrder({ view, note, pagePath }: { view: Extract<PayView, { state: 'open' }>; note: PayNote | null; pagePath: string }) {
  const totals = [
    { label: 'Shipping', amount: money(view.shippingCents) },
    ...(view.taxCents === null ? [] : [{ label: 'Sales tax', amount: money(view.taxCents) }]),
    { label: view.taxCents === null ? 'Total before tax' : 'Total', amount: money(view.totalCents), strong: true },
  ]
  return (
    <>
      <Receipt
        label={`Order ${orderNumber(view.number)}`}
        lines={view.lines.map((line, index) => ({
          key: String(index),
          title: line.title,
          detail: line.quantity > 1 ? `${line.quantity} × ${money(line.unitCents)}` : undefined,
          amount: money(line.quantity * line.unitCents),
        }))}
        totals={totals}
      />
      {view.taxCents === null && (
        <Text size="sm" tone="muted">
          {TAX_AT_CHECKOUT}
        </Text>
      )}
      {confirming(view, note) ? (
        <>
          {/* The event usually lands a moment later: the page asks again until it says paid (or 2 minutes pass) */}
          <ConfirmingRefresh />
          <Notice tone="ok">{PAY_CONFIRMING}</Notice>
          {/* Stripe sends the customer back here after leaving a payment method's own site too, paid or not */}
          <Text size="sm">
            <TextLink href={pagePath}>{PAY_SHOW_FORM}</TextLink>
          </Text>
        </>
      ) : (
        note === 'retry' && <Notice tone="danger">{PAY_RETRY}</Notice>
      )}
    </>
  )
}

/**
 * What the link shows for its order's state. `note` is what the address the customer was sent back to says
 * (`back`: from Stripe's form; `retry`: an old address from before the form was on the page); it changes only the
 * words, and only on an order still open: paid, clearing and closed say so whatever it is. `back` is honoured
 * only while the order holds a session: with none (it failed, or was let go) the address from history shows the
 * form again. `form` (the payment form) is drawn under an open order, never while it says it is confirming;
 * `pagePath` is the link's own path, without a note.
 */
export default function PayPage({ view, note, form = null, pagePath = '' }: { view: PayView; note: PayNote | null; form?: ReactNode; pagePath?: string }) {
  if (view.state === 'closed') {
    return (
      <PayFrame title="Payment link">
        <Text>{PAY_CLOSED}</Text>
      </PayFrame>
    )
  }
  const title = `Order ${orderNumber(view.number)}`
  if (view.state === 'open') {
    return (
      <PayFrame title={title} after={confirming(view, note) ? null : form}>
        <OpenOrder view={view} note={note} pagePath={pagePath} />
      </PayFrame>
    )
  }
  const words = { paid: PAY_PAID, clearing: PAY_CLEARING, refunded: PAY_REFUNDED }[view.state]
  return (
    <PayFrame title={title}>
      <Text>{words}</Text>
    </PayFrame>
  )
}
