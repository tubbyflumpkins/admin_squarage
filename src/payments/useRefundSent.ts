'use client'

import { useRouter } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefundHow } from './refund'

/** How often a page that sent a refund reads itself again, and for how long at most after the last one was sent. */
export const REFUND_REFRESH_MS = 3_000
export const REFUND_REFRESH_LIMIT_MS = 60_000

/**
 * A refund asked for and not yet shown: its cents, and how the ask ended (refundSentLine says each): sent, one
 * Stripe already had, or held by Stripe for approval. A held one may wait for days, or be denied: nothing of it is
 * stored, so the words last as long as the open page does, and a reload offers Refund again (whose press, while
 * the request waits, is answered held again and files nothing new).
 */
export type SentRefund = { cents: number; how: RefundHow }

/**
 * Refunds sent from this page that the order does not show yet. Admin only asks Stripe for a refund; the
 * webhook's `charge.refunded` records it a moment later, and nothing tells an open page. So the page keeps what
 * was sent, by order, with a number of the page's own data that a recorded refund moves (`markOf`: the order's
 * refunded cents, or what it has left), as it stood then: `sentFor` answers the cents while that number is the
 * same, and nothing once it has moved. While any is waiting and
 * the tab is shown, the page is read again every REFUND_REFRESH_MS, for at most REFUND_REFRESH_LIMIT_MS after the
 * last one was sent; after that the words stay until the page is next read.
 */
export function useRefundSent(markOf: (orderId: string) => number | null): { sentFor: (orderId: string) => SentRefund | null; noteSent: (orderId: string, cents: number, how: RefundHow) => void } {
  const router = useRouter()
  const [sent, setSent] = useState<ReadonlyMap<string, SentRefund & { mark: number | null }>>(new Map())
  const until = useRef(0)
  const sentFor = (orderId: string) => {
    const one = sent.get(orderId)
    return one && markOf(orderId) === one.mark ? { cents: one.cents, how: one.how } : null
  }
  const waiting = [...sent.keys()].some((orderId) => sentFor(orderId) !== null)

  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => {
      if (Date.now() >= until.current) return clearInterval(timer)
      if (document.visibilityState === 'visible') router.refresh()
    }, REFUND_REFRESH_MS)
    return () => clearInterval(timer)
  }, [waiting, router])

  // markOf is read as the refund is noted: what the order showed when it was sent
  const read = useRef(markOf)
  useEffect(() => {
    read.current = markOf
  })
  const noteSent = useCallback((orderId: string, cents: number, how: RefundHow) => {
    until.current = Date.now() + REFUND_REFRESH_LIMIT_MS
    setSent((now) => new Map(now).set(orderId, { cents, how, mark: read.current(orderId) }))
  }, [])
  return { sentFor, noteSent }
}
