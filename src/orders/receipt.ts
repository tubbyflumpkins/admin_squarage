import type { PickableProduct } from '@/catalog/catalog'
import { lineTitle } from '@/catalog/rules'
import { formatMoney } from '@/kit/money'
import type { ReceiptLine, ReceiptTotal } from '@/kit/Receipt'
import { lineCents, totalsOf } from './money'
import type { Order, OrderItem } from './order'

// The order's receipt as its one form holds it, and as the card shows it. Pure and client-safe.

const money = (cents: number) => formatMoney(cents, { cents: 'always' })

/**
 * One line of the form. `key` is the form's own name for the row. `id` is the stored line's, or null for a line
 * the form added; such a line picked from the products carries the variant it came from. A number field that
 * is empty is null until it is filled.
 */
export type DraftLine = {
  key: string
  id: string | null
  variantId: string | null
  productId: string | null
  title: string
  collection: string
  quantity: number | null
  unitCents: number | null
  fromStock: boolean
}

/** The whole receipt as its form holds it: the lines in their order, the stored lines taken out, shipping and tax. */
export type Draft = { lines: DraftLine[]; removed: string[]; shippingCents: number | null; taxCents: number | null }

type ReceiptOrder = Pick<Order, 'shippingCents' | 'taxCents' | 'discountCents' | 'discountCode'> & { items: readonly OrderItem[] }

/** The form as it opens: the order's lines as they are stored, nothing removed. */
export function draftOf(order: ReceiptOrder): Draft {
  return {
    lines: order.items.map((item) => ({
      key: item.id,
      id: item.id,
      variantId: null,
      productId: item.productId,
      title: item.title,
      collection: item.collection,
      quantity: item.quantity,
      unitCents: item.unitCents,
      fromStock: item.fromStock,
    })),
    removed: [],
    shippingCents: order.shippingCents,
    taxCents: order.taxCents,
  }
}

/** An empty line, typed by hand: one of it, its price still to fill. */
export function typedLine(key: string): DraftLine {
  return { key, id: null, variantId: null, productId: null, title: '', collection: '', quantity: 1, unitCents: null, fromStock: false }
}

/**
 * A line picked from the products: its title (the product's, then the variant's values), the product's
 * collection and the variant's price, as the picker holds them now. They are the line's own from then on: the
 * form shows them and they can be changed before the save. Null when no product has the variant.
 */
export function pickedLine(key: string, products: readonly PickableProduct[], variantId: string): DraftLine | null {
  for (const product of products) {
    const variant = product.variants.find((one) => one.id === variantId)
    if (variant) {
      return {
        key,
        id: null,
        variantId,
        productId: product.id,
        title: lineTitle(product.title, variant.optionValues),
        collection: product.collectionTitle ?? '',
        quantity: 1,
        unitCents: variant.priceCents,
        fromStock: false,
      }
    }
  }
  return null
}

/** The form without the line `key`: a stored line is remembered as removed, one the form added is simply dropped. */
export function withoutLine(draft: Draft, key: string): Draft {
  const line = draft.lines.find((one) => one.key === key)
  if (!line) return draft
  return { ...draft, lines: draft.lines.filter((one) => one.key !== key), removed: line.id === null ? draft.removed : [...draft.removed, line.id] }
}

/** What the form adds up to, an empty number counted as nothing, less the order's discount (`discountCents`: the form never changes it). */
export function draftTotals(draft: Draft, discountCents = 0): ReturnType<typeof totalsOf> {
  return totalsOf({
    items: draft.lines.map((line) => ({ quantity: line.quantity ?? 0, unitCents: line.unitCents ?? 0 })),
    shippingCents: draft.shippingCents ?? 0,
    taxCents: draft.taxCents ?? 0,
    discountCents,
  })
}

/** A discount as a receipt writes it: "-$50.00". */
export const discountAmount = (cents: number): string => `-${money(cents)}`

/** Whether two states of the form are the same receipt: what closing without saving would lose. */
export function sameDraft(a: Draft, b: Draft): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}

/**
 * What saveOrderReceipt takes: the form as it stands, and the order as the form opened with it (`start`, and
 * whether it was paid then), so a save over an order that changed in between is refused rather than putting the
 * old values back. An empty shipping or tax is zero; an empty quantity or price is sent as it is and refused
 * there, on its field.
 */
export function receiptInput(orderId: string, draft: Draft, start: Draft, paid: boolean) {
  return {
    id: orderId,
    lines: draft.lines.map((line) => ({
      id: line.id,
      variantId: line.id === null ? line.variantId : null,
      title: line.title,
      collection: line.collection,
      quantity: line.quantity,
      unitCents: line.unitCents,
      fromStock: line.fromStock,
    })),
    removed: draft.removed,
    shippingCents: draft.shippingCents ?? 0,
    taxCents: draft.taxCents ?? 0,
    opened: {
      lines: start.lines.flatMap((line) =>
        line.id === null ? [] : [{ id: line.id, title: line.title, collection: line.collection, quantity: line.quantity ?? 0, unitCents: line.unitCents ?? 0, fromStock: line.fromStock }],
      ),
      shippingCents: start.shippingCents ?? 0,
      taxCents: start.taxCents ?? 0,
      paid,
    },
  }
}

/**
 * What to say before a save that leaves an order Stripe paid at another total than Stripe took, or null: the
 * order is Stripe's own payment (not cancelled), and the form's total is not what was taken. Nothing here
 * charges or refunds, and the warning says so.
 */
export function stripeWarning(order: Pick<Order, 'paidVia' | 'cancelled' | 'stripePaidCents'>, totalCents: number): string | null {
  if (order.paidVia !== 'stripe' || order.cancelled || order.stripePaidCents === null || order.stripePaidCents === totalCents) return null
  return `Stripe took ${money(order.stripePaidCents)}. This makes the total ${money(totalCents)}. Nothing is charged or refunded here.`
}

/**
 * The receipt as the card shows it (the kit's Receipt): each line with how many at what price, then the sums. A
 * discount is a row of its own under the subtotal, naming its code when the order holds one, and the total is after it.
 */
export function receiptView(order: ReceiptOrder): { lines: ReceiptLine[]; totals: ReceiptTotal[] } {
  const totals = totalsOf(order)
  const discountCents = order.discountCents ?? 0
  const code = (order.discountCode ?? '').trim()
  return {
    lines: order.items.map((item) => ({
      key: item.id,
      title: item.title,
      detail: `${item.quantity} × ${money(item.unitCents)}${item.fromStock ? ' · From stock' : ''}`,
      amount: money(lineCents(item)),
    })),
    totals: [
      { label: 'Subtotal', amount: money(totals.subtotalCents) },
      ...(discountCents > 0 ? [{ label: code === '' ? 'Discount' : `Discount (${code})`, amount: discountAmount(discountCents) }] : []),
      { label: 'Shipping', amount: money(totals.shippingCents) },
      { label: 'Tax', amount: money(totals.taxCents) },
      { label: 'Total', amount: money(totals.totalCents), strong: true },
    ],
  }
}
