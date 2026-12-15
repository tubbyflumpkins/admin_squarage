import type { ReactNode } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import Logo from '@/kit/Logo'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import PageHeader from '@/kit/PageHeader'
import Receipt from '@/kit/Receipt'
import Text from '@/kit/Text'
import type { PayNote } from './payment'
import type { PayView } from './view'

// The customer's page (/pay/[token]): the studio's tiles, the order, one Pay button. Outside the office: no bar,
// no session. Server-safe (no hooks): the page, its not-found and its error boundary all draw it. It shows
// nothing of the customer: a link can be forwarded.

export const PAY_CLOSED = 'This link is not active. Write to us and we will send a new one.'
export const PAY_PAID = 'This order is paid. Thank you.'
export const PAY_CLEARING = 'Your bank payment is on its way. It can take a few business days.'
export const PAY_REFUNDED = 'This order was refunded.'
export const PAY_CONFIRMING = 'Thank you. We are confirming your payment.'
export const PAY_RETRY = 'That did not work. Press Pay to try again.'
export const PAY_FAILED = 'Something went wrong on our side. Try again in a minute.'
export const TAX_AT_CHECKOUT = 'Tax is worked out at checkout.'

const money = (cents: number) => formatMoney(cents, { cents: 'always' })

/** The frame of every customer page: the tiles above one card, narrow enough for a phone, centred on a desktop. */
export function PayFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="flex min-h-screen justify-center px-4 py-10 sm:py-16">
      <div className="flex w-full max-w-md flex-col gap-8">
        <div className="flex justify-center">
          <Logo instanceId="pay" still admin={false} />
        </div>
        <Card>
          <PageHeader title={title} />
          <div className="flex flex-col gap-5">{children}</div>
        </Card>
      </div>
    </main>
  )
}

/** An open order: what it comes to, and Pay (a plain form posting to `action`, the checkout route). */
function OpenOrder({ view, note, action }: { view: Extract<PayView, { state: 'open' }>; note: PayNote | null; action: string }) {
  const totals = [
    { label: 'Shipping', amount: money(view.shippingCents) },
    ...(view.taxCents === null ? [] : [{ label: 'Sales tax', amount: money(view.taxCents) }]),
    { label: view.taxCents === null ? 'Total before tax' : 'Total', amount: money(view.totalCents), strong: true },
  ]
  return (
    <>
      <Receipt
        label={`Order #${view.number}`}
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
      {note === 'back' ? (
        <Notice tone="ok">{PAY_CONFIRMING}</Notice>
      ) : (
        <>
          {note === 'retry' && <Notice tone="danger">{PAY_RETRY}</Notice>}
          <form method="post" action={action} className="flex flex-col gap-3">
            <div className="flex">
              <Button variant="primary" type="submit">
                Pay
              </Button>
            </div>
            <Text size="sm" tone="muted">
              You pay on Stripe&apos;s secure page.
            </Text>
          </form>
        </>
      )}
    </>
  )
}

/**
 * What the link shows for its order's state. `note` is what the address the customer was sent back to says
 * (`back`: from paying; `retry`: Pay did not get as far as Stripe); it changes only the words, and only on an
 * order still open: paid, clearing and closed say so whatever it is.
 */
export default function PayPage({ view, note, action }: { view: PayView; note: PayNote | null; action: string }) {
  if (view.state === 'closed') {
    return (
      <PayFrame title="Payment link">
        <Text>{PAY_CLOSED}</Text>
      </PayFrame>
    )
  }
  const title = `Order #${view.number}`
  if (view.state === 'open') {
    return (
      <PayFrame title={title}>
        <OpenOrder view={view} note={note} action={action} />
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
