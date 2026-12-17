'use client'

import Button from '@/kit/Button'
import ConfirmButton from '@/kit/ConfirmButton'
import { dayOfInstant, formatDay, type Day } from '@/kit/days'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import { useToast } from '@/kit/Toast'
import { useAction } from '@/lib/useAction'
import { createPayLink, removePayLink, replacePayLink } from '@/payments/actions'
import { linkProblem, type LinkOrder } from '@/payments/rules'

type LinkLineOrder = LinkOrder & { id: string }

/** What the page read about the order's payment link: Stripe connected or not, on a test key or not, the Stripe Tax switch, and the link's whole address (never on Order). */
export type PayLink = { connected: boolean; testMode: boolean; tax: boolean; address: string | null }

/** The link itself in a read-only field, with Copy, New link and Turn off link (both asked twice). */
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
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_max-content] items-center gap-2">
        <TextField label="Payment link" hideLabel value={address} onChange={() => {}} readOnly />
        <Button size="sm" onClick={() => void copy()}>
          Copy
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <ConfirmButton tone="plain" label="New link" confirmLabel="Replace it?" busy={replace.busy} disabled={busy} onConfirm={() => void replace.run({ id: orderId })} />
        <ConfirmButton label="Turn off link" confirmLabel="Turn it off?" busy={remove.busy} disabled={busy} onConfirm={() => void remove.run({ id: orderId })} />
        <Text as="span" size="sm" tone="muted">
          A new link stops the old one working.
        </Text>
      </div>
      {(replace.message ?? remove.message) && <Notice tone="danger">{replace.message ?? remove.message}</Notice>}
    </>
  )
}

/** Get payment link: makes the order's link (or hands back the one it has). */
function GetLink({ orderId }: { orderId: string }) {
  const create = useAction(createPayLink)
  return (
    <>
      <div>
        <Button size="sm" onClick={() => void create.run({ id: orderId })} busy={create.busy}>
          Get payment link
        </Button>
      </div>
      {create.message && <Notice tone="danger">{create.message}</Notice>}
    </>
  )
}

/**
 * The payment link of an order not paid yet, a quiet line under Mark paid: the link with Copy, or Get payment
 * link, or why there is none (linkProblem, with the Stripe Tax switch). Stripe not connected: it says so. On a
 * test key it says no real money is taken. A bank payment clearing: since when. What the link does and who may
 * have one are the payments' own (src/payments): this only places it on the receipt. `link.address` is built on
 * the server on this site's own base (payLinkOf), never from the address the page was opened through.
 */
export default function PayLinkLine({ order, link, today }: { order: LinkLineOrder; link: PayLink; today: Day }) {
  const problem = linkProblem(order, { tax: link.tax })
  return (
    <div role="group" aria-label="Payment link" className="flex flex-col gap-2">
      {link.connected && link.testMode && (
        <Text size="sm" tone="muted">
          Test mode. No real money is taken.
        </Text>
      )}
      {!link.connected ? (
        <Text size="sm" tone="muted">
          Payments are not connected yet.
        </Text>
      ) : order.paymentPendingAt !== null && !order.cancelled && order.paidDay === null ? (
        <Text size="sm">A bank payment is clearing. Started {formatDay(dayOfInstant(order.paymentPendingAt), today)}.</Text>
      ) : problem ? (
        <Text size="sm" tone="muted">
          {problem}
        </Text>
      ) : link.address ? (
        <TheLink orderId={order.id} address={link.address} />
      ) : (
        <GetLink orderId={order.id} />
      )}
    </div>
  )
}
