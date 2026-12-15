'use client'

import { useSyncExternalStore } from 'react'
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

const noChange = () => () => {}
/** This site's address (the link is one of its pages), read in the browser; '' while rendering on the server. */
function useOrigin(): string {
  return useSyncExternalStore(
    noChange,
    () => window.location.origin,
    () => '',
  )
}

/** The link itself, with Copy, New link and Turn off link (both asked twice). */
function TheLink({ orderId, path }: { orderId: string; path: string }) {
  const toast = useToast()
  const address = `${useOrigin()}${path}`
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
 * The order's payment link, under its money. Stripe not connected: it says so. A bank payment clearing: since
 * when. An order that may not have a link (linkProblem, with the Stripe Tax switch `tax`): why. Otherwise the
 * link, or Get payment link. `path` is the link's own path, read by the page from the order (never on Order).
 */
export default function PayLinkCard({
  order,
  tax,
  path,
  connected,
  today,
}: {
  order: LinkCardOrder
  tax: boolean
  path: string | null
  connected: boolean
  today: Day
}) {
  const problem = linkProblem(order, { tax })
  return (
    <Card title="Payment link">
      {!connected ? (
        <Text tone="muted">Payments are not connected yet.</Text>
      ) : order.paymentPendingAt !== null && !order.cancelled && order.paidDay === null ? (
        <Text>A bank payment is clearing. Started {formatDay(dayOfInstant(order.paymentPendingAt), today)}.</Text>
      ) : problem ? (
        <Text tone="muted">{problem}</Text>
      ) : path ? (
        <TheLink orderId={order.id} path={path} />
      ) : (
        <GetLink orderId={order.id} />
      )}
    </Card>
  )
}
