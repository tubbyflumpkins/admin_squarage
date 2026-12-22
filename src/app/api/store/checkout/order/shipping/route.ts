// public: the website's server sends an office order's address here, by the order's pay token in the body; it checks its own bearer secret (STORE_API_SECRET), rate-limited
import type { NextRequest } from 'next/server'
import { quoteOrderShipping } from '@/store/checkoutLive'

export const dynamic = 'force-dynamic'
// Seconds. Stripe's read and update of the order's session, and at worst its closing (10 s and one retry each,
// src/payments/stripe.ts). No carrier is asked: the option is the order's typed amount. 60 is the most a project
// not on Fluid compute may set.
export const maxDuration = 60

// POST /api/store/checkout/order/shipping. `order` is a word, not an id: a checkout's own shipping call is
// /api/store/checkout/<checkoutId>/shipping, and a checkout's id is never this word (CHECKOUT_ID, a UUID).
export async function POST(request: NextRequest) {
  return quoteOrderShipping(request)
}
