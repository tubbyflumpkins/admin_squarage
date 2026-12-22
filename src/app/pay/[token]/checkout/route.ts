// public: the customer's payment page asks here for its payment form; it finds the order by the link's token itself, rate-limited
import type { NextRequest } from 'next/server'
import { clientIp } from '@/email-capture/request'
import { checkout, liveCheckoutDeps, type CheckoutAnswer } from '@/payments/checkout'
import { payLimits } from '@/payments/limits'
import { PROBLEM_WORDS } from '@/payments/payWords'
import { arrivedThrough, payRedirect } from '@/payments/site'

// The function limit, in seconds: up to four Stripe calls in turn (the open session read, an old one expired, a new one
// made, one let go), each 10 s and one retry (src/payments/stripe.ts). A cut leaves at most a session Stripe expires
// by itself. 60 is the most a project not on Fluid compute may set.
export const maxDuration = 60

// POST /pay/<token>/checkout, from the customer's page as it loads (PayForm). It answers JSON: `{ clientSecret }`
// to mount Stripe's embedded form with, or `{ problem }` with the words the page shows. 200 either way, the same
// for any token that finds no order (never a word of why), and 429 with the words over a limit: five a minute
// per address, and twenty new sessions an hour per link (handing back the link's open session is not counted).
// Nothing here logs the token or a client secret (src/payments/checkout.ts names an order by its number).

const limits = payLimits()

const PRIVATE = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' }

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { ...PRIVATE, ...headers } })
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const now = Date.now()
  const busy = limits.checkout(clientIp(request.headers), now)
  if (busy) return json({ problem: busy.words }, 429, { 'Retry-After': String(busy.retryAfterSeconds) })
  // Office orders are paid on the website once the pay link base is set (payRedirect): this page then only sends the
  // customer there, so no session is made here. The words tell the page to reload, and the reload is the redirect.
  if (payRedirect(token, arrivedThrough(request.headers)) !== null) return json({ problem: PROBLEM_WORDS.closed })
  let answer: CheckoutAnswer
  try {
    answer = await checkout(token, liveCheckoutDeps(() => limits.newSession(token, now)))
  } catch (error) {
    console.error(`Pay: the checkout failed: ${error instanceof Error ? error.name : 'unknown error'}`)
    answer = { problem: 'retry' }
  }
  if ('clientSecret' in answer) return json({ clientSecret: answer.clientSecret })
  if ('refused' in answer) return json({ problem: answer.refused.words }, 429, { 'Retry-After': String(answer.refused.retryAfterSeconds) })
  return json({ problem: PROBLEM_WORDS[answer.problem] })
}
