'use client'

import { useState, type FormEvent } from 'react'
import Button from '@/kit/Button'
import Card from '@/kit/Card'
import ConfirmButton from '@/kit/ConfirmButton'
import Dialog, { DialogActions, DialogBody } from '@/kit/Dialog'
import Divider from '@/kit/Divider'
import Facts from '@/kit/Facts'
import MeasureField from '@/kit/MeasureField'
import { formatMoney } from '@/kit/money'
import Notice from '@/kit/Notice'
import Pill from '@/kit/Pill'
import Select from '@/kit/Select'
import Text from '@/kit/Text'
import TextField from '@/kit/TextField'
import TextLink from '@/kit/TextLink'
import Toggle from '@/kit/Toggle'
import { useToast } from '@/kit/Toast'
import { useAction } from '@/lib/useAction'
import { DELIVERY_LABELS } from '@/orders/order'
import { dayOfInstant, formatDay, type Day } from '@/kit/days'
import { HANDOFF, LABEL_STANDS, MAX_LABEL_BOXES, RELEASE_AFTER_MS, restFailedWords, statusWord } from './labels'
import {
  addTrackingByHand,
  buyShippingLabel,
  changeShipTo,
  checkLabelPurchase,
  getLabelPrices,
  markHandedOff,
  markShipmentDelivered,
  readShipmentLabels,
  refreshTracking,
  releaseLabelAttempt,
  removeShipment,
  sendShippedNow,
  undoShipmentDelivered,
  voidLabel,
  type LabelPrices,
} from './shipActions'
import { BLANK_BOX, BOX_FIELDS, boxInputOf, boxProblems, type BoxField, type BoxText } from './shippingSetup'
import type { OrderShippingView, ShipmentView } from './shipView'

const FIELD_LABEL: Record<BoxField, string> = { lengthIn: 'Length', widthIn: 'Width', heightIn: 'Height', weightLb: 'Weight' }
const FIELD_TEXT: Record<BoxField, keyof BoxText> = { lengthIn: 'length', widthIn: 'width', heightIn: 'height', weightLb: 'weight' }
const FIELD_UNIT: Record<BoxField, string> = { lengthIn: 'in', widthIn: 'in', heightIn: 'in', weightLb: 'lb' }
const FIELD_UNIT_NAME: Record<BoxField, string> = { lengthIn: 'inches', widthIn: 'inches', heightIn: 'inches', weightLb: 'pounds' }

/** A day inside a phrase: "asked today", not "asked Today". */
const inPhrase = (day: string) => (/^(Today|Tomorrow|Yesterday)$/.test(day) ? day.toLowerCase() : day)
/** A two-press confirm stays 30 seconds, not the kit's 4: a slow second press must not start over silently. */
const CONFIRM_STAYS_MS = 30_000
const money = (cents: number) => formatMoney(cents, { cents: 'always' })

/**
 * The order's Shipping card: what the customer chose and paid, the address as paid (and Change address), the boxes, the two presses that buy a
 * label (Get label prices, then Buy label), and each shipment as a row. A local delivery or a pickup has one button and no label. The server
 * decides everything (the buy rule is src/shipping/buy.ts); this is only its screen.
 */
export default function OrderShippingCard({ view, today }: { view: OrderShippingView; today: Day }) {
  const [addressOpen, setAddressOpen] = useState(false)
  const [handOpen, setHandOpen] = useState(false)
  const [buyOpen, setBuyOpen] = useState(false)
  const carrier = view.delivery === 'shipping'
  const canShip = view.paid && !view.cancelled && !view.refunded
  const live = view.shipments.filter((one) => one.status !== 'voided')
  const handoff = view.delivery === 'pickup' || view.delivery === 'local_delivery' ? view.delivery : null
  const changed = view.shipTo?.changedAt
  const shipments =
    view.shipments.length > 0 ? (
      <div className="flex flex-col gap-4">
        {view.shipments.map((shipment) => (
          <ShipmentBlock key={shipment.id} shipment={shipment} today={today} />
        ))}
      </div>
    ) : null
  // Once the order has a label the shipments come first, and buying another is behind a button: a second label is only on purpose
  const buying =
    canShip && carrier && !view.unsettled ? (
      <>
        {live.length > 0 && !buyOpen ? (
          <div className="flex flex-wrap gap-3">
            <Button onClick={() => setBuyOpen(true)}>Buy another label</Button>
            <Button onClick={() => setHandOpen(true)}>Add tracking by hand</Button>
          </div>
        ) : (
          <>
            <Buying view={view} />
            <div>
              <Button onClick={() => setHandOpen(true)}>Add tracking by hand</Button>
            </div>
          </>
        )}
      </>
    ) : null
  const pill = view.unsettled ? <Pill tone="orange">Label not confirmed</Pill> : view.state ? <Pill tone={view.state === 'delivered' ? 'green' : 'blue'}>{view.state === 'delivered' ? 'Arrived' : 'Shipped'}</Pill> : null
  return (
    <Card title="Shipping" action={pill}>
      <div className="flex flex-col gap-5">
        <Facts
          rows={[
            { label: 'Delivery', value: view.service ?? DELIVERY_LABELS[view.delivery] },
            ...(view.delivery === 'pickup' ? [] : [{ label: 'Customer paid for shipping', value: money(view.shippingCents) }]),
            ...(view.delivery === 'pickup'
              ? []
              : [
                  {
                    label: 'Address as paid',
                    value: (
                      <span className="flex flex-col gap-2">
                        <span>{view.addressText.trim() === '' ? 'None' : view.addressText}</span>
                        {carrier && <span>Label to: {view.labelTo}</span>}
                        {changed && (
                          <span>
                            <Pill tone="orange">Changed after payment</Pill>
                          </span>
                        )}
                        <span>
                          <Button size="sm" onClick={() => setAddressOpen(true)}>
                            Change address
                          </Button>
                        </span>
                      </span>
                    ),
                  },
                ]),
          ]}
        />

        {view.labelBeforeChange && <Notice tone="danger">A label was bought for the old address. Void it and buy again.</Notice>}
        {!view.labelBeforeChange && view.trackingBeforeChange && <Notice tone="neutral">This tracking was added before the address changed.</Notice>}
        {view.unsettled && <Unsettled shipment={view.unsettled} />}
        {live.length > 0 && shipments}
        {buying}
        {!canShip && carrier && (
          <Text size="sm" tone="muted">
            {view.refunded ? 'This order was refunded. No label can be bought.' : view.cancelled ? 'This order is cancelled. No label can be bought.' : 'This order is not paid. No label can be bought.'}
          </Text>
        )}

        {canShip && handoff && live.length === 0 && <HandOff orderId={view.orderId} delivery={handoff} />}

        {live.length === 0 && shipments && (
          <>
            <Divider />
            {shipments}
          </>
        )}
      </div>
      <ChangeAddress view={view} open={addressOpen} onClose={() => setAddressOpen(false)} />
      <ByHand view={view} open={handOpen} onClose={() => setHandOpen(false)} />
    </Card>
  )
}

// ---------------------------------------------------------------------------------------------------------
// Boxes, prices, buy

function Buying({ view }: { view: OrderShippingView }) {
  const toast = useToast()
  const [boxes, setBoxes] = useState<BoxText[]>(() => (view.boxes.length > 0 ? view.boxes : [{ ...BLANK_BOX }]))
  const [prices, setPrices] = useState<{ for: string; address: string; data: LabelPrices } | null>(null)
  const [rateId, setRateId] = useState<string | null>(null)
  const [email, setEmail] = useState(true)
  const [tried, setTried] = useState(false)
  const key = JSON.stringify(boxes)
  // The address as the page holds it now: prices asked for another address (changed here or in another tab) are gone
  const address = JSON.stringify(view.shipTo)
  const fresh = prices !== null && prices.for === key && prices.address === address ? prices.data : null
  const quote = useAction(getLabelPrices, {
    onDone: (data) => {
      setPrices({ for: key, address, data })
      // The customer's service when today's rates have it; otherwise none is picked for the person: they choose, and see the price on the button
      setRateId(data.defaultRateId)
    },
  })
  const buy = useAction(buyShippingLabel, {
    onDone: (data) => {
      toast.show(data.message)
      setPrices(null)
    },
  })
  const another = view.liveCount > 0
  const picked = fresh?.rates.find((rate) => rate.rateId === rateId) ?? null
  const edit = (at: number, field: BoxField, value: string) => setBoxes(boxes.map((box, i) => (i === at ? { ...box, [FIELD_TEXT[field]]: value } : box)))
  const problem = boxes.map((box) => boxProblems(boxInputOf(box)))

  function getPrices() {
    setTried(true)
    if (problem.some((one) => one !== null)) return
    // What the last Buy press was refused for was about the prices before these
    buy.clear()
    void quote.run({ orderId: view.orderId, boxes })
  }

  return (
    <div className="flex flex-col gap-4">
      {another && <Notice tone="neutral">This order already has a label. A second one is bought only on purpose.</Notice>}
      <Text weight="medium">Boxes</Text>
      {view.boxesNote && (
        <Text size="sm" tone="muted">
          {view.boxesNote}
        </Text>
      )}
      <div className="flex flex-col gap-4">
        {boxes.map((box, at) => {
          const found = problem[at]
          return (
            <div key={at} className="flex flex-col gap-2" role="group" aria-label={`Box ${at + 1}`}>
              <div className="flex min-h-8 items-center justify-between gap-3">
                <Text size="sm" tone="muted" weight="medium">
                  Box {at + 1}
                </Text>
                {boxes.length > 1 && (
                  <Button size="sm" onClick={() => setBoxes(boxes.filter((_, i) => i !== at))}>
                    <span className="sr-only">Remove box {at + 1}</span>
                    <span aria-hidden="true">Remove</span>
                  </Button>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {BOX_FIELDS.map((field) => (
                  <MeasureField
                    key={field}
                    label={FIELD_LABEL[field]}
                    unit={FIELD_UNIT[field]}
                    unitName={FIELD_UNIT_NAME[field]}
                    value={box[FIELD_TEXT[field]]}
                    onChange={(value) => edit(at, field, value)}
                    invalid={tried && found !== null && (found.fields[field] !== undefined || found.box !== undefined)}
                  />
                ))}
              </div>
              {tried && found !== null && (
                <Text size="sm" tone="danger">
                  {found.box ?? Object.values(found.fields)[0]}
                </Text>
              )}
            </div>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {boxes.length < MAX_LABEL_BOXES && <Button onClick={() => setBoxes([...boxes, { ...BLANK_BOX }])}>Add a box</Button>}
        <Button variant={fresh ? 'secondary' : 'primary'} busy={quote.busy} disabled={!view.shipFromSet || view.addressProblem !== null} onClick={getPrices}>
          Get label prices
        </Button>
      </div>
      {view.addressProblem !== null && (
        <Text size="sm" tone="danger">
          {view.addressProblem}
        </Text>
      )}
      {!view.shipFromSet && (
        <Text size="sm" tone="muted">
          Set the ship-from address in Settings first.
        </Text>
      )}
      {quote.message && <Notice tone="danger">{quote.message}</Notice>}

      {fresh && (
        <div className="flex flex-col gap-3">
          {fresh.notice && <Notice tone="neutral">{fresh.notice}</Notice>}
          <Select
            label="Service"
            value={rateId}
            options={fresh.rates.map((rate) => ({ value: rate.rateId, label: `${rate.carrier} ${rate.service}, ${money(rate.amountCents)}${rate.estimatedDays ? `, ${rate.estimatedDays} ${rate.estimatedDays === 1 ? 'day' : 'days'}` : ''}${rate.needsEmail ? ' (needs the studio email)' : ''}` }))}
            onChange={setRateId}
            hideEmpty
          />
          {fresh.rates.some((rate) => rate.needsEmail) && (
            <Text size="sm" tone="muted">
              USPS needs the studio&apos;s email. Add it in <TextLink href="/settings">Settings, Ships from</TextLink>.
            </Text>
          )}
          {picked && (
            <Facts
              rows={[
                { label: 'Service', value: `${picked.carrier} ${picked.service}` },
                { label: "Today's price to the studio", value: money(picked.amountCents) },
                { label: 'Customer paid for shipping', value: money(view.shippingCents) },
              ]}
            />
          )}
          {picked && picked.amountCents !== view.shippingCents && (
            <Text size="sm" tone={picked.amountCents > view.shippingCents ? 'danger' : 'muted'}>
              {money(Math.abs(picked.amountCents - view.shippingCents))} {picked.amountCents > view.shippingCents ? 'more' : 'less'} than the customer paid.
            </Text>
          )}
          <Toggle checked={email} onChange={setEmail} label="Email the customer the tracking" disabled={!view.hasEmail} />
          {!view.hasEmail && (
            <Text size="sm" tone="muted">
              This order has no email address, so nothing can be sent.
            </Text>
          )}
          <div>
            <Button
              variant="primary"
              busy={buy.busy}
              disabled={picked === null || picked.needsEmail === true}
              onClick={() => picked && void buy.run({ orderId: view.orderId, rateId: picked.rateId, expectedCents: picked.amountCents, boxes, known: view.liveCount, emailCustomer: email && view.hasEmail })}
            >
              {picked ? `${another ? 'Buy another label' : 'Buy label'} · ${money(picked.amountCents)}` : another ? 'Buy another label' : 'Buy label'}
            </Button>
          </div>
        </div>
      )}
      {/* Outside the prices: a refusal that also takes the prices away ("The address changed.") must still be there to read, until prices are asked again */}
      {buy.message && (
        <Notice tone="danger">
          <span className="flex flex-col gap-1">
            {buy.message.split('\n').map((line, at) => (at === 0 ? <span key={at}>{line}</span> : <Text as="span" size="sm" key={at}>{line}</Text>))}
          </span>
        </Notice>
      )}
    </div>
  )
}

/** A purchase whose answer was lost: nothing is assumed, and Check again asks Shippo. 30 minutes on, the owner may release it, never before and never by a check alone. */
function Unsettled({ shipment }: { shipment: ShipmentView }) {
  const toast = useToast()
  const check = useAction(checkLabelPurchase, { onDone: (data) => toast.show(data.message) })
  const release = useAction(releaseLabelAttempt, { onDone: (data) => toast.show(data.message) })
  const releasableAt = shipment.createdMs + RELEASE_AFTER_MS
  const old = Date.now() >= releasableAt
  return (
    <Notice tone="danger">
      <span className="flex flex-col gap-2">
        <span>We could not confirm this label. Check again.</span>
        {!old && (
          <span>
            It can be released from {new Date(releasableAt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' })}.
          </span>
        )}
        <span className="flex flex-wrap items-center gap-3">
          <Button size="sm" busy={check.busy} onClick={() => void check.run({ shipmentId: shipment.id })}>
            Check again
          </Button>
          {old && <ConfirmButton stayMs={CONFIRM_STAYS_MS} label="Release this attempt" confirmLabel="Release it for good?" busy={release.busy} onConfirm={() => void release.run({ shipmentId: shipment.id })} />}
        </span>
        {old && <span>Only do this if no label arrived. If one shows up later in Shippo, void it there.</span>}
        {(check.message ?? release.message) && <span>{check.message ?? release.message}</span>}
      </span>
    </Notice>
  )
}

function HandOff({ orderId, delivery }: { orderId: string; delivery: 'local_delivery' | 'pickup' }) {
  const done = useAction(markHandedOff)
  return (
    <div className="flex flex-col gap-2">
      <div>
        <Button variant="primary" busy={done.busy} onClick={() => void done.run({ orderId })}>
          {HANDOFF[delivery].button}
        </Button>
      </div>
      {done.message && <Notice tone="danger">{done.message}</Notice>}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------
// One shipment

/** What the cost line says of a voided label's refund. A rejected or unknown refund never reads as money back. */
function refundWords(shipment: ShipmentView, today: Day): string {
  const refund = shipment.refund
  if (refund === null) return ''
  switch (refund.kind) {
    case 'refunded':
      return ', refunded'
    case 'asked':
      return refund.day ? `, refund asked ${inPhrase(formatDay(dayOfInstant(new Date(refund.day)), today))}` : ', refund asked'
    case 'overdue':
      return ''
    case 'rejected':
      return ''
    case 'standing':
      return ''
    case 'other':
      return `, Shippo's word for the refund: ${refund.word ?? 'unknown'}`
  }
}

function ShipmentBlock({ shipment, today }: { shipment: ShipmentView; today: Day }) {
  const toast = useToast()
  const refresh = useAction(refreshTracking, { onDone: (data) => toast.show(data.message) })
  const deliver = useAction(markShipmentDelivered)
  const voided = useAction(voidLabel)
  const removed = useAction(removeShipment)
  const undone = useAction(undoShipmentDelivered)
  const send = useAction(sendShippedNow, { onDone: (data) => toast.show(data.message) })
  const recheck = useAction(checkLabelPurchase, { onDone: (data) => toast.show(data.message) })
  const reread = useAction(readShipmentLabels, { onDone: (data) => toast.show(data.message) })
  const isVoided = shipment.status === 'voided'
  const failure = refresh.message ?? deliver.message ?? undone.message ?? voided.message ?? removed.message ?? send.message ?? recheck.message ?? reread.message
  const title = shipment.released ? 'Released attempt' : [shipment.carrier, shipment.service].filter(Boolean).join(' ') || 'Shipment'
  return (
    <div className="flex flex-col gap-2" role="group" aria-label={title}>
      <div className="flex flex-wrap items-center gap-3">
        <Text weight="medium">{title}</Text>
        <Pill tone={isVoided ? 'neutral' : shipment.status === 'delivered' ? 'green' : 'blue'}>{shipment.released ? 'Released' : shipment.removed ? 'Removed' : statusWord(shipment.status)}</Pill>
        {shipment.costCents !== null && (
          <Text size="sm" tone="muted" numeric>
            Label {money(shipment.costCents)}
            {refundWords(shipment, today)}
          </Text>
        )}
      </div>
      <Facts
        rows={[
          ...(shipment.trackingNumber
            ? [{ label: 'Tracking', value: shipment.trackingUrl && !isVoided ? <TextLink href={shipment.trackingUrl} external tone="default">{shipment.trackingNumber}</TextLink> : isVoided ? <Text as="span" tone="muted">{shipment.trackingNumber}</Text> : shipment.trackingNumber }]
            : []),
          ...(shipment.shippedDay && !isVoided ? [{ label: 'Shipped', value: formatDay(shipment.shippedDay, today) }] : []),
          ...(shipment.deliveredDay ? [{ label: 'Delivered', value: formatDay(shipment.deliveredDay, today) }] : []),
          ...(isVoided ? [] : [{ label: 'Email', value: shipment.email.words === '' ? 'None' : shipment.email.words }]),
        ]}
      />
      {isVoided && shipment.email.state === 'sent' && <Notice tone="danger">The customer was emailed this tracking before {shipment.removed ? 'it was removed' : 'the label was voided'}. Tell them.</Notice>}
      {shipment.released && (
        <div className="flex flex-col gap-2">
          <Text size="sm" tone="muted">
            Released attempt, {formatDay(shipment.released.day, today)}. If a label turns up in Shippo for this order, void it there.
            {shipment.released.word ? ` Shippo's word: ${shipment.released.word}.` : ''}
          </Text>
          {shipment.releasedFound && <Notice tone="danger">Shippo now shows a label for this attempt. Void it to get it refunded.</Notice>}
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" busy={recheck.busy} onClick={() => void recheck.run({ shipmentId: shipment.id })}>
              Check again
            </Button>
            {shipment.releasedFound && <ConfirmButton stayMs={CONFIRM_STAYS_MS} label="Void label" confirmLabel="Void this label?" busy={voided.busy} onConfirm={() => void voided.run({ shipmentId: shipment.id })} />}
          </div>
        </div>
      )}
      {/* Several labels whose refunds differ: each one's state, so a problem on one never hides another */}
      {isVoided && shipment.refund?.each && (
        <Text size="sm" tone="muted">
          {shipment.refund.each}
        </Text>
      )}
      {isVoided && shipment.refund?.kind === 'rejected' && <Notice tone="danger">Shippo did not refund this label. Look at it in Shippo.</Notice>}
      {isVoided && shipment.refund?.kind === 'overdue' && <Notice tone="danger">Not refunded after 14 days. Ask Shippo.</Notice>}
      {isVoided && !shipment.released && shipment.refund?.kind === 'standing' && <Notice tone="danger">{LABEL_STANDS}</Notice>}
      {/* Voided while Shippo's list held fewer labels than boxes: no refund was asked for a label that was not listed, so it is said loudly and Check refund
          (which reads the list again) stays for as long as the record is short, also once the refund that was asked is final */}
      {isVoided && !shipment.released && shipment.short && shipment.short.missing > 0 && (
        <Notice tone="danger">
          Shippo listed {shipment.short.read} of {shipment.short.boxes} labels for this shipment. No refund was asked for the rest. Check refund reads Shippo&apos;s list again.
        </Notice>
      )}
      {/* The rest failed at Shippo: no label was made for them, so nothing is left to give back */}
      {isVoided && !shipment.released && shipment.short && shipment.short.missing === 0 && (
        <Text size="sm" tone="muted">
          {restFailedWords(shipment.short)}
        </Text>
      )}
      {isVoided && !shipment.released && shipment.throughShippo && shipment.refund !== null && (shipment.refund.kind !== 'refunded' || (shipment.short !== null && shipment.short.missing > 0)) && (
        <div className="flex flex-wrap items-center gap-3">
          <Button size="sm" busy={refresh.busy} onClick={() => void refresh.run({ shipmentId: shipment.id })}>
            Check refund
          </Button>
          {shipment.refund.kind === 'standing' && <ConfirmButton stayMs={CONFIRM_STAYS_MS} label="Void label" confirmLabel="Void this label?" busy={voided.busy} onConfirm={() => void voided.run({ shipmentId: shipment.id })} />}
        </div>
      )}
      {!isVoided && shipment.labelNotice && <Notice tone="neutral">{shipment.labelNotice}</Notice>}
      {/* Fewer labels on record than boxes: each was paid for, so it is said until the list is whole, with the press that reads Shippo's list again */}
      {!isVoided && shipment.short && (
        <Notice tone="danger">
          <span className="flex flex-col gap-2">
            <span>
              {shipment.short.missing === 0
                ? `${restFailedWords(shipment.short)} ${shipment.short.boxes - shipment.short.read === 1 ? 'That box has' : 'Those boxes have'} no label. Look at it in Shippo.`
                : `${shipment.short.read} of ${shipment.short.boxes} labels read.${shipment.short.failed > 0 ? ` Shippo lists ${shipment.short.failed} as failed.` : ''} The rest were paid for too. Read them again.`}
            </span>
            <span>
              <Button size="sm" busy={reread.busy} onClick={() => void reread.run({ shipmentId: shipment.id })}>
                Read labels again
              </Button>
            </span>
          </span>
        </Notice>
      )}
      {!isVoided && (
        <div className="flex flex-wrap items-center gap-3">
          {shipment.labelUrls.map((url, at) => (
            <Button size="sm" href={url} external key={url}>
              {shipment.labelUrls.length > 1 ? `Print label ${at + 1}` : 'Print label'}
            </Button>
          ))}
          {shipment.throughShippo && (
            <Button size="sm" busy={refresh.busy} onClick={() => void refresh.run({ shipmentId: shipment.id })}>
              Refresh tracking
            </Button>
          )}
          {shipment.status !== 'delivered' && (
            <Button size="sm" busy={deliver.busy} onClick={() => void deliver.run({ shipmentId: shipment.id })}>
              Mark delivered
            </Button>
          )}
          {shipment.email.action && (
            <Button size="sm" busy={send.busy} onClick={() => void send.run({ shipmentId: shipment.id })}>
              {shipment.email.action}
            </Button>
          )}
          {shipment.removable && (
            <ConfirmButton stayMs={CONFIRM_STAYS_MS} label={shipment.removable} confirmLabel={shipment.removable === 'Undo delivered' ? 'Undo it?' : 'Remove it?'} tone="plain" busy={removed.busy} onConfirm={() => void removed.run({ shipmentId: shipment.id })} />
          )}
          {/* A Shippo label marked delivered by a wrong press: back to shipped (then Void label shows again). Two presses, like its neighbours */}
          {shipment.undoDelivered && (
            <ConfirmButton stayMs={CONFIRM_STAYS_MS} label="Undo delivered" confirmLabel="Undo it?" tone="plain" busy={undone.busy} onConfirm={() => void undone.run({ shipmentId: shipment.id })} />
          )}
          {shipment.throughShippo && shipment.status !== 'delivered' && (
            <ConfirmButton stayMs={CONFIRM_STAYS_MS} label="Void label" confirmLabel="Void this label?" busy={voided.busy} onConfirm={() => void voided.run({ shipmentId: shipment.id })} />
          )}
        </div>
      )}
      {failure && <Notice tone="danger">{failure}</Notice>}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------------------
// The two dialogs

function ChangeAddress({ view, open, onClose }: { view: OrderShippingView; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Change address" width="w-[min(92vw,520px)]">
      {open && <AddressForm view={view} onClose={onClose} />}
    </Dialog>
  )
}

function AddressForm({ view, onClose }: { view: OrderShippingView; onClose: () => void }) {
  const stored = view.shipTo
  const [form, setForm] = useState({
    name: stored?.name || view.customerName,
    line1: stored?.address.line1 ?? '',
    line2: stored?.address.line2 ?? '',
    city: stored?.address.city ?? '',
    state: stored?.address.state ?? '',
    postalCode: stored?.address.postal_code ?? '',
  })
  const save = useAction(changeShipTo, { onDone: onClose })
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }))
  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ orderId: view.orderId, ...form })
  }
  const fields = save.fields
  return (
    <form onSubmit={submit}>
      <DialogBody>
        {view.paid && (
          <Text size="sm" tone="muted">
            This order is paid. The change is marked on the card. The next label goes to the new address. A label already bought is not changed.
          </Text>
        )}
        <TextField label="Name" name="name" value={form.name} onChange={set('name')} required error={fields.name} />
        <TextField label="Street" name="line1" value={form.line1} onChange={set('line1')} required error={fields.line1} />
        <TextField label="Line 2" name="line2" value={form.line2} onChange={set('line2')} error={fields.line2} />
        <TextField label="City" name="city" value={form.city} onChange={set('city')} required error={fields.city} />
        <TextField label="State" name="state" value={form.state} onChange={set('state')} required error={fields.state} placeholder="CA" />
        <TextField label="ZIP" name="postalCode" value={form.postalCode} onChange={set('postalCode')} required error={fields.postalCode} />
        {save.message && <Notice tone="danger">{save.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={save.busy}>
          Save
        </Button>
      </DialogActions>
    </form>
  )
}

function ByHand({ view, open, onClose }: { view: OrderShippingView; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Add tracking by hand" width="w-[min(92vw,520px)]">
      {open && <ByHandForm view={view} onClose={onClose} />}
    </Dialog>
  )
}

function ByHandForm({ view, onClose }: { view: OrderShippingView; onClose: () => void }) {
  const [form, setForm] = useState({ carrier: '', trackingNumber: '', trackingUrl: '' })
  const [email, setEmail] = useState(true)
  const save = useAction(addTrackingByHand, { onDone: onClose })
  const set = (key: keyof typeof form) => (value: string) => setForm((f) => ({ ...f, [key]: value }))
  function submit(e: FormEvent) {
    e.preventDefault()
    void save.run({ orderId: view.orderId, ...form, emailCustomer: email && view.hasEmail })
  }
  const fields = save.fields
  return (
    <form onSubmit={submit}>
      <DialogBody>
        <Text size="sm" tone="muted">
          For freight, or a label bought somewhere else. The order counts as shipped.
        </Text>
        <TextField label="Carrier" name="carrier" value={form.carrier} onChange={set('carrier')} required error={fields.carrier} />
        <TextField label="Tracking number" name="trackingNumber" value={form.trackingNumber} onChange={set('trackingNumber')} required error={fields.trackingNumber} />
        <TextField label="Tracking address (optional)" name="trackingUrl" type="url" value={form.trackingUrl} onChange={set('trackingUrl')} placeholder="https://" error={fields.trackingUrl} />
        <Toggle checked={email} onChange={setEmail} label="Email the customer the tracking" disabled={!view.hasEmail} />
        {save.message && <Notice tone="danger">{save.message}</Notice>}
      </DialogBody>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" busy={save.busy}>
          Add tracking
        </Button>
      </DialogActions>
    </form>
  )
}
