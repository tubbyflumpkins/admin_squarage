// public: Stripe's webhook; no session can sign in here, so Stripe's signature over the raw body is the gate
import { after } from 'next/server'
import { afterPayment } from '@/mail/orderMail'
import { sendRow, waitingConfirmations } from '@/mail/orderMailLive'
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
  const { status, paidOrderNumber, later } = await handleWebhook(body, request.headers.get('stripe-signature') ?? '', reader)
  // After the answer is on its way and the batch has committed, never inside it: the customer's confirmation.
  // afterPayment never rejects, so a mail that fails can never change what Stripe was told.
  if (paidOrderNumber !== undefined) {
    try {
      after(afterPayment(paidOrderNumber, waitingConfirmations, sendRow))
    } catch (error) {
      // Scheduling can never change what Stripe is told about a payment that is committed: the row stays Waiting for the office
      console.error(`Stripe webhook: the confirmation could not be scheduled (${error instanceof Error ? error.name : 'unknown error'})`)
    }
  }
  // The same for the rest a payment hands over (a link's other sessions expired): the batch is committed, and a throw while scheduling changes nothing
  for (const work of later ?? []) {
    try {
      after(work)
    } catch (error) {
      console.error(`Stripe webhook: follow-up work could not be scheduled (${error instanceof Error ? error.name : 'unknown error'})`)
    }
  }
  return answer(status)
}

function answer(status: number): Response {
  return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } })
}
