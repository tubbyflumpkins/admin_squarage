'use client'

import Button from '@/kit/Button'
import Card from '@/kit/Card'
import ConfirmButton from '@/kit/ConfirmButton'
import { dayOfInstant, formatDay, type Day } from '@/kit/days'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useToast } from '@/kit/Toast'
import { useAction } from '@/lib/useAction'
import { createPayLink, removePayLink, replacePayLink } from './actions'
import { linkProblem, type LinkOrder } from './rules'

type LinkCardOrder = LinkOrder & { id: string }

/** The link itself, with Copy, New link and Turn off link (both asked twice). */
function TheLink({ orderId, address }: { orderId: string; address: string }) {
  const toast = useToast()
  const replace = useAction(replacePayLink, { onDone: () => toast.show('New link made. The old one no longer works.') })
  const remove = useAction(removePayLink, { onDone: () => toast.show('Link turned off.') })
  const busy = replace.busy || remove.busy

  async function copy() {
    try {
      await navigator.clipboard.writeText(address)
      toast.show('Link copied.')
    } catch {
      toast.show('Could not copy. Select the link and copy it.')
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <TextField label="Payment link" hideLabel value={address} onChange={() => {}} readOnly />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void copy()}>
          Copy
        </Button>
        <ConfirmButton tone="plain" label="New link" confirmLabel="Replace it?" busy={replace.busy} disabled={busy} onConfirm={() => void replace.run({ id: orderId })} />
        <ConfirmButton label="Turn off link" confirmLabel="Turn it off?" busy={remove.busy} disabled={busy} onConfirm={() => void remove.run({ id: orderId })} />
      </div>
      <Text size="sm" tone="muted">
        A new link stops the old one working.
      </Text>
      {(replace.message ?? remove.message) && <Notice tone="danger">{replace.message ?? remove.message}</Notice>}
    </div>
  )
}

/** Get payment link: makes the order's link (or hands back the one it has). */
function GetLink({ orderId }: { orderId: string }) {
  const create = useAction(createPayLink)
  return (
    <div className="flex flex-col gap-3">
      <div>
        <Button onClick={() => void create.run({ id: orderId })} busy={create.busy}>
          Get payment link
        </Button>
      </div>
      {create.message && <Notice tone="danger">{create.message}</Notice>}
    </div>
  )
}

/**
 * The order's payment link, under its money. Stripe not connected: it says so. On a test key it says no real
 * money is taken, above whatever else it shows. A bank payment clearing: since
 * when. An order that may not have a link (linkProblem, with the Stripe Tax switch `tax`): why. Otherwise the
 * link, or Get payment link. `address` is the link's whole address, built on the server on this site's own
 * base (payLinkOf), never from the address the page was opened through; it is never on Order.
 */
export default function PayLinkCard({
  order,
  tax,
  address,
  connected,
  testMode = false,
  today,
}: {
  order: LinkCardOrder
  tax: boolean
  address: string | null
  connected: boolean
  /** Stripe on a test key (paymentsMode `test`): a link takes no real money, and the card says so. */
  testMode?: boolean
  today: Day
}) {
  const problem = linkProblem(order, { tax })
  return (
    <Card title="Payment link">
      <div className="flex flex-col gap-3">
        {connected && testMode && (
          <Text size="sm" tone="muted">
            Test mode. No real money is taken.
          </Text>
        )}
        {!connected ? (
          <Text tone="muted">Payments are not connected yet.</Text>
        ) : order.paymentPendingAt !== null && !order.cancelled && order.paidDay === null ? (
          <Text>A bank payment is clearing. Started {formatDay(dayOfInstant(order.paymentPendingAt), today)}.</Text>
        ) : problem ? (
          <Text tone="muted">{problem}</Text>
        ) : address ? (
          <TheLink orderId={order.id} address={address} />
        ) : (
          <GetLink orderId={order.id} />
        )}
      </div>
    </Card>
  )
}
