'use client'

import { useState } from 'react'
import type { Day } from '@/kit/days'
import List from '@/kit/List'
import { formatMoney } from '@/kit/money'
import PillMenu from '@/kit/PillMenu'
import Text from '@/kit/Text'
import { useToast } from '@/kit/Toast'
import { callAction } from '@/lib/useAction'
import { markOrderPaid, setOrderStep } from './actions'
import { MONEY_LABELS, MONEY_TONES, STEP_TONES, groupsFor, moneyMenu, rowNote, stepChoices, type ListTab, type MoneyAct, type MoneyMark } from './list'
import { orderNumber, type OrderStep, type OrderSummary } from './order'
import { refundSentLine } from '@/payments/refund'
import RefundDialog, { type RefundAsk } from '@/payments/RefundDialog'
import { useRefundSent } from '@/payments/useRefundSent'
import PaidDialog from './PaidDialog'
import PayConfirmDialog, { type PayAsk } from './PayConfirmDialog'
import StepDialogs, { type StepAsk } from './StepDialogs'
import { STEP_LABELS, asksFirst } from './steps'
import UnpayDialog from './UnpayDialog'

/** Something picked in a row: shown while its save runs, and after it until the page's rows come back. */
type Held<Value> = { value: Value; busy: boolean; rows: readonly OrderSummary[] }
type Result = { ok: true } | { ok: false; message: string }

/**
 * The picks of one tag down the list, by order id. A pick shows at once; when its save fails it goes back to
 * what is stored and the reason is a toast; saved, it shows until fresh rows arrive, and then what is stored
 * shows. A row picked again while its first save runs belongs to the later pick.
 */
function usePicks<Value>(rows: readonly OrderSummary[]) {
  const toast = useToast()
  const [picks, setPicks] = useState<ReadonlyMap<string, Held<Value>>>(new Map())
  const live = (id: string) => {
    const pick = picks.get(id)
    return pick && (pick.busy || pick.rows === rows) ? pick : null
  }

  /** Puts `to` where the row's pick is (or takes it away, for null), but only while the row still holds `from`. */
  function put(id: string, from: Held<Value> | null, to: Held<Value> | null) {
    setPicks((now) => {
      if (from && now.get(id) !== from) return now
      const next = new Map(now)
      if (to) next.set(id, to)
      else next.delete(id)
      return next
    })
  }

  return {
    /** What the row shows: the pick while it saves and until fresh rows arrive, then whatever is stored. */
    shown: (id: string, stored: Value): Value => live(id)?.value ?? stored,
    saving: (id: string): boolean => live(id)?.busy === true,
    async save(id: string, value: Value, run: () => Promise<Result>) {
      const held: Held<Value> = { value, busy: true, rows }
      put(id, null, held)
      const result = await run()
      put(id, held, result.ok ? { ...held, busy: false } : null)
      if (!result.ok) toast.show(result.message, 'danger')
    },
  }
}

const EMPTY: Record<ListTab, { title: string; hint?: string }> = {
  open: { title: 'No open orders.', hint: 'Type one in with New order.' },
  done: { title: 'No orders done yet.' },
  cancelled: { title: 'No cancelled orders.' },
}

/**
 * One tab of the Orders list. Open is grouped by step, Done and Cancelled are one group each (an empty group is
 * not drawn). A row says the order's number, the customer, its lines in a few words, the total, its money and
 * the day that matters next, and it opens the order.
 *
 * Its two tags are the same control, a pill that opens a menu (the kit's PillMenu), so an order is moved on
 * without opening it. The step, at the row's end, saves as it is picked; "Shipped..." asks for the tracking
 * first. The money, in its column, does what the order's own page does and nothing it refuses (moneyMenu,
 * list.ts): a way it was paid marks it paid in full today, with the page's own action, asked once first when
 * the payment could not be taken back (PayConfirmDialog); "Mark paid..." (a bank payment clearing), "Not paid
 * after all..." and "Refund..." (Stripe holds money on the order: its own payment, or a stray one, whose choice
 * names Stripe's payment) open the page's own dialogs. A refund sent is said in a toast and in the tag's menu,
 * which offers no second one until the rows show it (useRefundSent); a refusal that says the row is behind the
 * order closes the dialog and is a toast. Where there is nothing to pick the tag is plain. A cancelled order has no step to set and no
 * money to mark.
 */
export default function OrderList({ rows, tab, today }: { rows: readonly OrderSummary[]; tab: ListTab; today: Day }) {
  const steps = usePicks<OrderStep>(rows)
  const moneys = usePicks<MoneyMark>(rows)
  const [asking, setAsking] = useState<StepAsk | null>(null)
  const [money, setMoney] = useState<{ kind: 'pay' | 'unpay'; row: OrderSummary } | null>(null)
  const [paying, setPaying] = useState<PayAsk | null>(null)
  const [refunding, setRefunding] = useState<RefundAsk | null>(null)
  const toast = useToast()
  // A refund recorded moves what the row has left to refund (to nothing, once refunded in full)
  const refunds = useRefundSent((id) => rows.find((row) => row.id === id)?.refundLeftCents ?? null)

  const stepOf = (row: OrderSummary) => steps.shown(row.id, row.step)
  const moneyOf = (row: OrderSummary) => moneys.shown(row.id, row.money)

  function choose(row: OrderSummary, step: OrderStep) {
    if (step === stepOf(row)) return
    if ((step === 'shipped' || step === 'ready_for_pickup') && asksFirst(stepOf(row), step, row.hasEmail)) {
      return setAsking({ step, order: { id: row.id, number: row.number, hasEmail: row.hasEmail, tracks: row.paidDay !== null } })
    }
    // callAction, not useAction: two rows can be set in quick succession
    void steps.save(row.id, step, () => callAction(setOrderStep, { id: row.id, step }))
  }

  /** What the order page's Mark paid sends with nothing changed in it: the whole order, today. */
  const pay = (id: string, via: PayAsk['via']) => void moneys.save(id, 'paid', () => callAction(markOrderPaid, { id, paidDay: today, paidVia: via }))

  function act(row: OrderSummary, what: MoneyAct) {
    if (what.kind === 'ask_pay') return setMoney({ kind: 'pay', row })
    if (what.kind === 'ask_unpay') return setMoney({ kind: 'unpay', row })
    if (what.kind === 'ask_refund') return row.refundLeftCents !== null && setRefunding({ id: row.id, number: row.number, leftCents: row.refundLeftCents, stray: row.refundStray })
    // A payment that could not be taken back asks once first; one that could is saved at the pick
    if (what.final) return setPaying({ id: row.id, number: row.number, totalCents: row.totalCents, via: what.via })
    pay(row.id, what.via)
  }

  function moneyTag(row: OrderSummary) {
    const mark = moneyOf(row)
    // While its payment saves the tag offers nothing: a second pick must not race the first
    // A status just picked here that the rows do not hold yet: whether its payment could be taken back is not
    // known until they come back, so it asks first
    const final = row.payIsFinal || steps.shown(row.id, row.step) !== row.step
    const sent = refunds.sentFor(row.id)
    // A refund sent and not yet in the rows: the tag says so and offers nothing until it is
    const menu = moneys.saving(row.id)
      ? { choices: [], note: null }
      : sent !== null
        ? { choices: [], note: refundSentLine(sent.cents, sent.already) }
        : moneyMenu({ ...row, money: mark, payIsFinal: final })
    return (
      <PillMenu
        label={`Payment of order ${orderNumber(row.number)}`}
        tone={MONEY_TONES[mark]}
        note={menu.note}
        choices={menu.choices.map((choice) => ({ key: choice.key, label: choice.label, tone: choice.tone, current: choice.current, onSelect: () => choice.act && act(row, choice.act) }))}
      >
        {MONEY_LABELS[mark]}
      </PillMenu>
    )
  }

  function stepTag(row: OrderSummary) {
    const step = stepOf(row)
    return (
      <PillMenu
        label={`Status of order ${orderNumber(row.number)}`}
        tone={STEP_TONES[step]}
        choices={stepChoices(row.delivery, (to) => asksFirst(step, to, row.hasEmail)).map((choice) => ({
          key: choice.value,
          label: choice.label,
          tone: STEP_TONES[choice.value],
          current: choice.value === step,
          onSelect: () => choose(row, choice.value),
        }))}
      >
        {STEP_LABELS[step]}
      </PillMenu>
    )
  }

  return (
    <>
      <List
        columns={[
          {
            key: 'number',
            width: 'max-content',
            render: (row) => (
              <Text as="span" tone="muted" numeric>
                <span className="sr-only">Order</span> {orderNumber(row.number)}
              </Text>
            ),
          },
          { key: 'customer', width: '1fr', render: (row) => row.customerName },
          {
            key: 'items',
            width: '2fr',
            render: (row) => <Text as="span" size="sm" tone="muted">{row.itemsLine || 'No items yet'}</Text>,
          },
          { key: 'total', align: 'right', render: (row) => <Text as="span" numeric>{formatMoney(row.totalCents, { cents: 'auto' })}</Text> },
          { key: 'money', control: true, render: moneyTag },
          {
            key: 'note',
            align: 'right',
            render: (row) => {
              const note = rowNote({ ...row, step: stepOf(row) }, today)
              return <Text as="span" size="sm" tone={note.late ? 'danger' : 'muted'}>{note.text}</Text>
            },
          },
        ]}
        groups={groupsFor(tab, rows)}
        rowKey={(row) => row.id}
        rowHref={(row) => `/orders/${row.id}`}
        // The status tags line up down the list: each starts at the left of the last track
        trailing={(row) => (row.cancelled ? null : <div className="flex w-full justify-start">{stepTag(row)}</div>)}
        empty={EMPTY[tab]}
      />
      <StepDialogs asking={asking} onClose={() => setAsking(null)} />
      <RefundDialog
        asking={refunding}
        onClose={() => setRefunding(null)}
        onSent={(cents, already) => {
          if (!refunding) return
          refunds.noteSent(refunding.id, cents, already)
          toast.show(refundSentLine(cents, already))
        }}
        // The order is not what the row showed: the dialog has closed, and the rows are being read afresh
        onStale={(message) => toast.show(message, 'danger')}
      />
      <PayConfirmDialog
        asking={paying}
        onCancel={() => setPaying(null)}
        onConfirm={(asked) => {
          setPaying(null)
          pay(asked.id, asked.via)
        }}
      />
      {/* The order page's own dialogs, naming the order: one is open at a time */}
      {money && <PaidDialog orderId={money.row.id} number={money.row.number} today={today} clearing={money.row.money === 'clearing'} open={money.kind === 'pay'} onClose={() => setMoney(null)} />}
      {money && <UnpayDialog orderId={money.row.id} number={money.row.number} stripeHolds={money.row.stripeHolds} open={money.kind === 'unpay'} onClose={() => setMoney(null)} />}
    </>
  )
}
