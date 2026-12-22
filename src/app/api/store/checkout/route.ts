// public: the website's server starts a checkout here; it checks its own bearer secret (STORE_API_SECRET), rate-limited
import type { NextRequest } from 'next/server'
import { startCheckout } from '@/store/checkoutLive'

export const dynamic = 'force-dynamic'
// Seconds. Up to four Stripe calls in turn (read, expire, create, let go), each 10 s and one retry at most
// (src/payments/stripe.ts). The website gives up after 15 s; this only keeps a slow Stripe from cutting a write in
// two. 60 is the most a project not on Fluid compute may set.
export const maxDuration = 60

export async function POST(request: NextRequest) {
  return startCheckout(request)
}
