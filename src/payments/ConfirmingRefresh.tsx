'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useRef } from 'react'

// The customer's page while it says "We are confirming your payment" (PayPage.tsx draws this then, and only
// then): back from Stripe's form, the payment's event usually lands a second or so after the page was drawn, and
// the page stayed on those words until a reload. So it reads itself again (Next's router.refresh: the server
// draws the page anew, nothing is navigated, nothing typed is lost) every 3 seconds. Once the order is paid, or
// holds no session any more, the page no longer draws this, which stops it. After 2 minutes it stops by itself
// and the words stay as they are: a payment whose event never arrives is the runbook's matter, not a loop's.
// Each read is a view of the page, counted by its limit (60 a minute per address: this makes 20). No Stripe here.

/** How often the confirming page reads itself again, and for how long at most. */
export const CONFIRM_REFRESH_MS = 3_000
export const CONFIRM_REFRESH_LIMIT_MS = 2 * 60 * 1000

/** Draws nothing: while it is on the page, the page is read again every CONFIRM_REFRESH_MS, for CONFIRM_REFRESH_LIMIT_MS at most. */
export default function ConfirmingRefresh() {
  const router = useRouter()
  // Counted across the effect's runs (React runs it twice in development), so the limit is the page's, not a run's
  const reads = useRef(0)

  useEffect(() => {
    const most = CONFIRM_REFRESH_LIMIT_MS / CONFIRM_REFRESH_MS
    if (reads.current >= most) return
    const timer = setInterval(() => {
      reads.current += 1
      router.refresh()
      if (reads.current >= most) clearInterval(timer)
    }, CONFIRM_REFRESH_MS)
    return () => clearInterval(timer)
  }, [router])

  return null
}
