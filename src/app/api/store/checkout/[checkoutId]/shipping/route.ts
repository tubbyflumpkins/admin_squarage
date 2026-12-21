// public: the website's server asks for a checkout's delivery offers here; it checks its own bearer secret (STORE_API_SECRET), rate-limited
import type { NextRequest } from 'next/server'
import { quoteShipping } from '@/store/checkoutLive'

export const dynamic = 'force-dynamic'
// Seconds. Shippo's quote (5 s, src/shipping/shippo.ts), then Stripe's read and update of the session (10 s and one
// retry each, src/payments/stripe.ts). 60 is the most a project not on Fluid compute may set.
export const maxDuration = 60

export async function POST(request: NextRequest, { params }: { params: Promise<{ checkoutId: string }> }) {
  return quoteShipping(request, (await params).checkoutId)
}
