// public: Stripe's webhook; no session can sign in here, so Stripe's signature over the raw body is the gate
import { eventReader } from '@/payments/stripe'
import { handleWebhook, MAX_WEBHOOK_BYTES, readRawBody } from '@/payments/webhook'

// POST /api/stripe/webhook (src/payments/webhook.ts). POST only: any other method is Next's 405. With no signing
// secret it answers 500 having read nothing. Otherwise the body is read as raw text, no further than 64 KB of
// bytes actually read (413 past it), and its signature verified before anything is parsed or any row is read.
// No rate limiter, on purpose: Stripe's retries must never be refused, and a request that is not signed with the
// secret is refused (400) before it costs a database read.

export async function POST(request: Request) {
  const reader = eventReader()
  if (!reader) return answer((await handleWebhook('', '', null)).status)
  const body = await readRawBody(request, MAX_WEBHOOK_BYTES)
  if (body === null) return answer(413)
  const { status } = await handleWebhook(body, request.headers.get('stripe-signature') ?? '', reader)
  return answer(status)
}

function answer(status: number): Response {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
}
