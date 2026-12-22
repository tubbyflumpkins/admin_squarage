'use client'

import { useRef, useState, type FormEvent } from 'react'
import type { PickableProduct } from '@/catalog/catalog'
import { PICKER_WIDTH } from '@/catalog/DesignPicker'
import ProductPicker from '@/catalog/ProductPicker'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import { dayOfInstant, type Day } from '@/kit/days'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Divider from '@/kit/Divider'
import MoneyField from '@/kit/MoneyField'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import NumberField from '@/kit/NumberField'
import Pill from '@/kit/Pill'
import Receipt from '@/kit/Receipt'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import TextLink from '@/kit/TextLink'
import Toggle from '@/kit/Toggle'
import { useAction } from '@/lib/useAction'
import { useCloseGuard, useGuardedClose, type CloseGuard } from '@/lib/useCloseGuard'
import { stopWaitingForPayment } from '@/payments/actions'
import { refundOffer, refundSentLine } from '@/payments/refund'
import RefundDialog from '@/payments/RefundDialog'
import { strayPayment, stripeDifference } from '@/payments/rules'
import { useRefundSent } from '@/payments/useRefundSent'
import { saveOrderReceipt } from './actions'
import { MONEY_LABELS, MONEY_TONES, moneyLine, moneyMarkOf } from './list'
import { collectionChoices, type Order } from './order'
import PaidDialog from './PaidDialog'
import PayLinkLine, { type PayLink } from './PayLinkLine'
import { discountAmount, draftOf, draftTotals, pickedLine, receiptInput, receiptView, sameDraft, stripeWarning, typedLine, withoutLine, type Draft, type DraftLine } from './receipt'
import { whenDay } from './rules'

type ReceiptOrder = Pick<
  Order,
  | 'id' | 'number' | 'items' | 'delivery' | 'shippingCents' | 'taxCents' | 'discountCents' | 'discountCode' | 'paidDay' | 'paidVia' | 'cancelled'
  | 'paymentPendingAt' | 'stripePaidCents' | 'stripePaidAt' | 'refundedCents'
>

const money = (cents: number) => formatMoney(cents, { cents: 'always' })
/** The dialog's width with the form in it: wide enough for a line's four fields side by side. */
const FORM_WIDTH = 'w-[min(94vw,860px)]'

/**
 * The whole receipt as one form: each line (what it is, its collection, how many, the price each, whether it
 * comes from stock) with Remove, a line added by hand or picked from the products, then shipping and tax, and
 * what it all comes to as it is typed. One Save writes all of it at once (saveOrderReceipt), or none of it.
 * Picking from the products takes the dialog over and hands back a line filled from the product, which can
 * still be changed before the save. A paid order keeps at least one line, so its last one cannot be removed.
 * On an order Stripe paid, a total other than what Stripe took is said before the save (stripeWarning). The save
 * carries what the form opened with, and is refused when the order is no longer that ("This order changed.
 * Close this and open it again."). While anything differs from what it opened with, closing asks first.
 */
function ReceiptForm({
  order,
  products,
  collections,
  onClose,
  onPicking,
  guard,
}: {
  order: ReceiptOrder
  products: readonly PickableProduct[]
  collections: readonly string[]
  onClose: () => void
  /** Tells the card the picker has the dialog (it is narrower, and titled for what it does). */
  onPicking: (picking: boolean) => void
  guard: CloseGuard
}) {
  const [start] = useState<Draft>(() => draftOf(order))
  // Whether it was paid when the form opened, kept with `start`: the page may refresh the order under an open form
  const [paidAtOpen] = useState(() => order.paidDay !== null)
  const [draft, setDraft] = useState(start)
  const [picking, setPicking] = useState(false)
  const made = useRef(0)
  const save = useAction(saveOrderReceipt, { onDone: onClose })
  const { asking, stopAsking, requestClose } = useCloseGuard({ guard, changed: !sameDraft(draft, start), onClose })
  const change = (next: (now: Draft) => Draft) => {
    stopAsking()
    setDraft(next)
  }
  const setLine = <K extends keyof DraftLine>(key: string, field: K) => (value: DraftLine[K]) =>
    change((now) => ({ ...now, lines: now.lines.map((line) => (line.key === key ? { ...line, [field]: value } : line)) }))
  const add = (line: DraftLine | null) => line && change((now) => ({ ...now, lines: [...now.lines, line] }))
  const newKey = () => `new-${++made.current}`
  const pick = (on: boolean) => {
    setPicking(on)
    onPicking(on)
  }

  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run(receiptInput(order.id, draft, start, paidAtOpen))
  }

  if (picking) {
    return (
      <ProductPicker
        products={products}
        onPick={(variantId) => {
          add(pickedLine(newKey(), products, variantId))
          pick(false)
        }}
        onCancel={() => pick(false)}
      />
    )
  }

  // The order's discount (a code on the website's checkout) is Stripe's: said, never a field, and the total is after it
  const discountCents = order.discountCents ?? 0
  const totals = draftTotals(draft, discountCents)
  const warning = stripeWarning(order, totals.totalCents)
  const lastOfPaid = order.paidDay !== null && draft.lines.length === 1
  const fields = save.fields
  return (
    <form onSubmit={submit}>
      <DialogBody>
        {draft.lines.length === 0 && <Text tone="muted">No items yet.</Text>}
        {draft.lines.map((line, i) => (
          <div key={line.key} role="group" aria-label={`Item ${i + 1}`} className="flex flex-col gap-3">
            {i > 0 && <Divider />}
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)_6rem_8rem] items-start gap-3">
              <TextField label="Item" name={`title-${line.key}`} value={line.title} onChange={setLine(line.key, 'title')} placeholder="Tall Standard, walnut" required error={fields[`lines.${i}.title`]} />
              <Select
                label="Collection"
                name={`collection-${line.key}`}
                value={line.collection === '' ? null : line.collection}
                options={collectionChoices(collections, line.collection).map((name) => ({ value: name, label: name }))}
                onChange={(value) => setLine(line.key, 'collection')(value ?? '')}
                error={fields[`lines.${i}.collection`]}
              />
              <NumberField label="Quantity" name={`quantity-${line.key}`} value={line.quantity} onChange={setLine(line.key, 'quantity')} min={1} max={999} required error={fields[`lines.${i}.quantity`]} />
              <MoneyField label="Price each" name={`price-${line.key}`} cents={line.unitCents} onChange={setLine(line.key, 'unitCents')} required error={fields[`lines.${i}.unitCents`]} />
            </div>
            <div className="flex items-center justify-between gap-4">
              <Toggle label="From stock" checked={line.fromStock} onChange={setLine(line.key, 'fromStock')} />
              <div className="flex items-center gap-4">
                {line.productId && (
                  <Text as="span" size="sm">
                    <TextLink href={`/products/${line.productId}`}>Product</TextLink>
                  </Text>
                )}
                <Button size="sm" onClick={() => change((now) => withoutLine(now, line.key))} disabled={lastOfPaid}>
                  Remove
                </Button>
              </div>
            </div>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => add(typedLine(newKey()))}>Add item</Button>
          <Button onClick={() => pick(true)}>From products</Button>
          <Text as="span" size="sm" tone="muted">
            An item from stock needs no build task.
          </Text>
        </div>
        <Divider />
        <div className="grid grid-cols-[8rem_8rem_minmax(0,1fr)] items-end gap-3">
          <MoneyField label="Shipping" name="shipping" cents={draft.shippingCents} onChange={(cents) => change((now) => ({ ...now, shippingCents: cents }))} error={fields.shippingCents} />
          <MoneyField label="Tax" name="tax" cents={draft.taxCents} onChange={(cents) => change((now) => ({ ...now, taxCents: cents }))} error={fields.taxCents} />
          <div className="flex flex-col items-end gap-1 pb-1.5">
            <Text as="span" size="sm" tone="muted" numeric>
              Subtotal {money(totals.subtotalCents)}
            </Text>
            {discountCents > 0 && (
              <Text as="span" size="sm" tone="muted" numeric>
                Discount {discountAmount(discountCents)}
              </Text>
            )}
            <Text as="span" weight="bold" numeric>
              Total {money(totals.totalCents)}
            </Text>
          </div>
        </div>
        {warning && <Notice tone="danger">{warning}</Notice>}
        {save.message && <Notice tone="danger">{save.message}</Notice>}
        {asking && !save.message && <Notice tone="neutral">You have unsaved changes.</Notice>}
      </DialogBody>
      <DialogActions>
        {asking ? (
          <Button onClick={onClose} disabled={save.busy}>
            Discard
          </Button>
        ) : (
          <Button onClick={requestClose}>Cancel</Button>
        )}
        <Button variant="primary" type="submit" busy={save.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

export const STOP_WAITING_ASK = 'Stop waiting for this bank payment? If it arrives later, the order is still marked paid.'

/**
 * Stop waiting, beside Mark paid on an order whose bank payment is clearing: a quiet button that asks first in a
 * dialog (STOP_WAITING_ASK). Confirmed, the order no longer reads clearing; a refusal shows in the dialog.
 */
function StopWaiting({ orderId }: { orderId: string }) {
  const [asking, setAsking] = useState(false)
  const close = () => setAsking(false)
  const stop = useAction(stopWaitingForPayment, { onDone: close })
  return (
    <>
      <Button onClick={() => setAsking(true)}>Stop waiting</Button>
      <Dialog open={asking} onClose={() => !stop.busy && close()} title="Stop waiting">
        {asking && (
          <>
            <DialogBody>
              <Text>{STOP_WAITING_ASK}</Text>
              {stop.message && <Notice tone="danger">{stop.message}</Notice>}
            </DialogBody>
            <DialogActions>
              <Button onClick={close} disabled={stop.busy}>
                Keep waiting
              </Button>
              <Button onClick={() => void stop.run({ id: orderId })} busy={stop.busy}>
                Stop waiting
              </Button>
            </DialogActions>
          </>
        )}
      </Dialog>
    </>
  )
}

/**
 * The order as a receipt: each line with how many at what price and what it comes to, then the subtotal,
 * shipping, tax and the total. One Edit opens all of it as one form (ReceiptForm). At the top, before the lines,
 * the payment's state at a glance: the list's own mark, colour coded (moneyMarkOf, MONEY_LABELS, MONEY_TONES), and
 * one plain line of how and when (moneyLine: "Paid by Stripe on Dec 5.", "Not paid yet.", "... Refunded $20.00 of
 * $110.00."); a cancelled order never paid has the line alone. Under the total, what can be done about the money:
 * not paid, the one button that marks it paid (asking first while a bank payment is clearing, when a quiet Stop
 * waiting sits beside it) and its payment link as a quiet line. A cancelled order offers neither. Money Stripe
 * took that is not the order's payment (strayPayment: paid another way, not paid, or cancelled) and not yet all
 * refunded is said in red, with what is still to refund once part of it was. Any order Stripe holds money of
 * has Refund (refundOffer; none while payments are not connected), which asks first (RefundDialog): under the
 * sums for an order Stripe paid, on the red line for a stray payment, so it never reads as refunding the cash
 * (the dialog names Stripe's payment then). Sent, the card says so and offers no second one until the order
 * shows it (useRefundSent: the webhook records a refund, not this page); refused because the order is not what
 * the card showed, the words are said under the sums until Refund is asked again. On an order
 * Stripe paid, an amount other than the total is said there too (stripeDifference). `products` is the catalog
 * as plain data for the form's picker, `collections` its collection titles, `payLink` what the page read about
 * the link, `refundedDay` the day the last refund was recorded when the page knows it.
 */
export default function ReceiptCard({
  order,
  today,
  products,
  collections,
  payLink,
  refundedDay = null,
}: {
  order: ReceiptOrder
  today: Day
  products: readonly PickableProduct[]
  collections: readonly string[]
  payLink: PayLink
  refundedDay?: Day | null
}) {
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const [paying, setPaying] = useState(false)
  const [refunding, setRefunding] = useState(false)
  // Words of a refund refused because the order is not what this card showed; said under the sums until Refund is asked again
  const [refused, setRefused] = useState<string | null>(null)
  const refunds = useRefundSent(() => order.refundedCents ?? 0)
  const close = () => {
    setOpen(false)
    setPicking(false)
  }
  const { guard, requestClose } = useGuardedClose(close)
  const view = receiptView(order)
  const stray = strayPayment(order)
  const differs = stripeDifference(order)
  const mark = moneyMarkOf(order)
  const clearing = order.paidDay === null && order.paymentPendingAt !== null
  const strayOn = order.stripePaidAt ? ` ${whenDay(dayOfInstant(order.stripePaidAt), today)}` : ''
  // What Refund may give back; none while payments are not connected. A refund sent and not yet shown waits its turn
  const offer = refundOffer(order, payLink.connected)
  const sent = refunds.sentFor(order.id)
  const mayPay = order.paidDay === null && !order.cancelled
  const mayRefund = offer !== null && sent === null
  // Refund sits where the money it gives back is said: on the red line of a stray payment, else under the sums
  const refundButton = mayRefund && (
    <Button
      onClick={() => {
        setRefused(null)
        setRefunding(true)
      }}
    >
      Refund
    </Button>
  )
  // What sits under the sums; with none of it the card ends at the total
  const under = mayPay || mayRefund || sent !== null || refused !== null || stray !== null || differs !== null
  return (
    <Card title="Receipt" action={<Button size="sm" onClick={() => setOpen(true)}>Edit</Button>}>
      <div className="flex flex-col gap-4">
        <div role="group" aria-label="Payment" className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {!(order.cancelled && mark === 'unpaid') && <Pill tone={MONEY_TONES[mark]}>{MONEY_LABELS[mark]}</Pill>}
          <Text tone={order.cancelled && mark === 'unpaid' ? 'muted' : 'default'}>{moneyLine(order, today, refundedDay)}</Text>
        </div>
        {order.items.length === 0 && <Text tone="muted">No items yet. Add them with Edit.</Text>}
        <Receipt label="Items" lines={view.lines} totals={view.totals} />
        {under && <Divider />}
        {under && (
          <div className="flex flex-col gap-3">
            {(mayPay || (mayRefund && !stray)) && (
              <div className="flex flex-wrap justify-end gap-2">
                {mayPay && clearing && <StopWaiting orderId={order.id} />}
                {mayPay && (
                  <Button variant="primary" onClick={() => setPaying(true)}>
                    Mark paid
                  </Button>
                )}
                {!stray && refundButton}
              </div>
            )}
            {stray && (
              <div role="group" aria-label="Stripe payment" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <Text tone="danger">
                  Stripe took {money(stray.takenCents)}
                  {strayOn}. {stray.refundedCents > 0 ? `${money(stray.leftCents)} is still to refund.` : 'It is still to refund.'}
                </Text>
                {refundButton}
              </div>
            )}
            {sent !== null && <Text tone="muted">{refundSentLine(sent.cents, sent.already)}</Text>}
            {refused !== null && (
              <div role="alert">
                <Text tone="danger">{refused}</Text>
              </div>
            )}
            {differs && (
              <Text tone="danger">
                Stripe took {money(differs.takenCents)}. The order&apos;s total is {money(differs.totalCents)}.
              </Text>
            )}
            {mayPay && <PayLinkLine order={order} link={payLink} today={today} />}
          </div>
        )}
      </div>
      <Dialog open={open} onClose={requestClose} title={picking ? 'Add from products' : 'Receipt'} width={picking ? PICKER_WIDTH : FORM_WIDTH}>
        {open && <ReceiptForm order={order} products={products} collections={collections} onClose={close} onPicking={setPicking} guard={guard} />}
      </Dialog>
      <PaidDialog orderId={order.id} today={today} clearing={clearing} open={paying} onClose={() => setPaying(false)} />
      <RefundDialog
        asking={refunding && offer !== null ? { id: order.id, number: order.number, ...offer } : null}
        onClose={() => setRefunding(false)}
        onSent={(cents, already) => refunds.noteSent(order.id, cents, already)}
        onStale={setRefused}
      />
    </Card>
  )
}
