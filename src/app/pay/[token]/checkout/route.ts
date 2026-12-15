// public: the customer's Pay button on a payment link; it finds the order by the link's token itself, rate-limited
import type { NextRequest } from 'next/server'
import { clientIp } from '@/email-capture/request'
import { checkout, liveCheckoutDeps, type CheckoutAnswer } from '@/payments/checkout'
import { payLimits } from '@/payments/limits'

// POST /pay/<token>/checkout, from the page's plain form. It answers 303 either on to Stripe's Checkout or back
// to the link's page, the same for any token that finds no order: never a word of why. Nothing here logs the
// token (src/payments/checkout.ts names an order by its number).

const limits = payLimits()

const PRIVATE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }

function see(location: string): Response {
  return new Response(null, { status: 303, headers: { ...PRIVATE, Location: location } })
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  // The link's own page, as the request spelled it (already a path on this site, encoded as it came)
  const page = request.nextUrl.pathname.replace(/\/checkout\/?$/, '')
  const refused = limits.checkout(clientIp(request.headers), token, Date.now())
  if (refused) {
    const headers = { ...PRIVATE, 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': String(refused.retryAfterSeconds) }
    return new Response(refused.words, { status: 429, headers })
  }
  let answer: CheckoutAnswer
  try {
    answer = await checkout(token, liveCheckoutDeps())
  } catch (error) {
    console.error(`Pay: the checkout failed: ${error instanceof Error ? error.name : 'unknown error'}`)
    answer = { page: 'retry' }
  }
  if ('stripe' in answer) return see(answer.stripe)
  return see(answer.page ? `${page}?note=${answer.page}` : page)
}
