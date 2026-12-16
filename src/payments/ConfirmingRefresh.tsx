'use client'

import { useParams } from 'next/navigation'
import { useEffect, useRef } from 'react'
import { stillConfirming } from './confirming'

// The customer's page while it says "We are confirming your payment" (PayPage.tsx draws this then, and only
// then): back from Stripe's form, the payment's event usually lands a second or so after the page was drawn, and
// the page stayed on those words until a reload. So it asks again every 3 seconds (stillConfirming, a server
// action: the database only, no Stripe), and the answer that says the order is paid, or holds no session any
// more, carries the page drawn anew: nothing is navigated, and the page then no longer draws this, which stops it.
//
// An ask that fails (no connection, the page limit's 429, a server's 5xx, a deployment in between) changes
// nothing: the words stay, and the next tick asks again. That is why it is an action and not router.refresh,
// which answers a failed read by leaving the page for a plain navigation. A hidden tab asks nothing; it asks once
// as it is shown again. Two minutes after the page first drew this (by the clock, however long the tab slept) it
// stops by itself and the words stay as they are: a payment whose event never arrives is the runbook's matter,
// not a loop's. Each ask is counted as a view of the page (60 a minute per address: this makes 20).

/** How often the confirming page asks again, and for how long at most after it first said confirming. */
export const CONFIRM_REFRESH_MS = 3_000
export const CONFIRM_REFRESH_LIMIT_MS = 2 * 60 * 1000

/** Draws nothing: while it is on the page and the tab is shown, the page asks again every CONFIRM_REFRESH_MS, until CONFIRM_REFRESH_LIMIT_MS have passed. */
export default function ConfirmingRefresh() {
  const { token } = useParams<{ token: string }>()
  // Kept across the effect's runs (React runs it twice in development): the clock is the page's, not a run's
  const started = useRef<number | null>(null)
  const asking = useRef(false)

  useEffect(() => {
    started.current ??= Date.now()
    const until = started.current + CONFIRM_REFRESH_LIMIT_MS
    if (Date.now() >= until) return
    const stop = () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', ask)
    }
    function ask() {
      if (Date.now() >= until) return stop()
      // One at a time: a slow answer is waited for, not asked for again
      if (document.visibilityState !== 'visible' || asking.current) return
      asking.current = true
      void stillConfirming(token)
        // A failed ask leaves the page as it is: the next tick tries again
        .catch(() => {})
        .finally(() => (asking.current = false))
    }
    const timer = setInterval(ask, CONFIRM_REFRESH_MS)
    document.addEventListener('visibilitychange', ask)
    return stop
  }, [token])

  return null
}
