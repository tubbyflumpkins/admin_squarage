// public: the website's server asks what became of a checkout here; it checks its own bearer secret (STORE_API_SECRET), rate-limited
import type { NextRequest } from 'next/server'
import { orderStatus } from '@/store/orderStatusLive'

export const dynamic = 'force-dynamic'
// Seconds. At most one Stripe read of the session (10 s and one retry, src/payments/stripe.ts) after the database's.
export const maxDuration = 30

/**
 * `/api/store/order/<statusToken>`. An optional catch-all, so every address under /api/store/order (none, or more
 * than one segment) answers the status call's own JSON 404 rather than Next's HTML one: the website reads a JSON
 * 404 as "no such order" and anything else as "no answer". Only one segment can be a token.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token?: string[] }> }) {
  const parts = (await params).token ?? []
  return orderStatus(request, parts.length === 1 ? parts[0] : '')
}

/** Any other method: a JSON 405 that says what is allowed, never Next's empty one. */
const notAllowed = () => Response.json({ problem: 'method' }, { status: 405, headers: { Allow: 'GET', 'Cache-Control': 'no-store' } })
export const POST = notAllowed
export const PUT = notAllowed
export const PATCH = notAllowed
export const DELETE = notAllowed
