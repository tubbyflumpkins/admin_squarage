'use client'

import Button from '@/kit/Button'
import Card from '@/kit/Card'
import ConfirmButton from '@/kit/ConfirmButton'
import Notice from '@/kit/Notice'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import TextLink from '@/kit/TextLink'
import { useToast } from '@/kit/Toast'
import { useAction } from '@/lib/useAction'
import { emailOrder } from './emailActions'
import type { ReceiptLink } from './receiptLink'

const NO_LINK: Record<'no_link' | 'no_site', string> = {
  no_link: 'This order has no receipt link yet.',
  no_site: 'The website address is not set on this machine, so the link cannot be shown.',
}

/**
 * The order's page on the website, the customer's receipt: the link with Copy link, and Email the receipt, which
 * asks before it sends (a second press) and can be pressed again later: each ask is a new send. Only the last
 * one is kept (the order has one receipt row, made new by each send), so the line under it says "Receipt last
 * emailed 12/17", never a list. Under them, what the order has mailed about itself (`sent`: "Confirmation sent
 * 12/5", "Receipt last emailed 12/17", "Receipt waiting"), each leading to the Emails tab. A cancelled order, or one refunded in full, is not
 * mailed a receipt (`mayEmail`); an order with no email address says so. The link's address is built on the
 * server and handed here alone: its token is on no shared type.
 */
export default function ReceiptLinkCard({ orderId, link, hasEmail, mayEmail, sent }: { orderId: string; link: ReceiptLink; hasEmail: boolean; mayEmail: boolean; sent: readonly string[] }) {
  const toast = useToast()
  const send = useAction(emailOrder, { onDone: (data) => toast.show(data.message === 'Sent.' ? 'Receipt sent.' : data.message) })

  async function copy(address: string) {
    try {
      await navigator.clipboard.writeText(address)
      toast.show('Link copied.')
    } catch {
      toast.show('Could not copy. Select the link and copy it.')
    }
  }

  return (
    <Card title="Receipt link">
      <div className="flex flex-col gap-3">
        {link.address !== null ? (
          <div className="grid grid-cols-[minmax(0,1fr)_max-content] items-center gap-2">
            <TextField label="Receipt link" hideLabel value={link.address} onChange={() => {}} readOnly />
            <Button size="sm" onClick={() => void copy(link.address)}>
              Copy link
            </Button>
          </div>
        ) : (
          <Text size="sm" tone="muted">
            {NO_LINK[link.why]}
          </Text>
        )}
        {mayEmail && link.address !== null && (
          <div className="flex flex-wrap items-center gap-3">
            <ConfirmButton tone="plain" label="Email the receipt" confirmLabel="Send it?" busy={send.busy} disabled={!hasEmail} onConfirm={() => void send.run({ id: orderId, kind: 'receipt' })} />
            {!hasEmail && (
              <Text as="span" size="sm" tone="muted">
                This order has no email address.
              </Text>
            )}
          </div>
        )}
        {send.message && <Notice tone="danger">{send.message}</Notice>}
        {sent.map((line) => (
          <Text key={line} size="sm" tone="muted">
            <TextLink href="/emails">{line}</TextLink>
          </Text>
        ))}
      </div>
    </Card>
  )
}
