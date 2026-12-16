// public: the website's server asks what became of a checkout here; it checks its own bearer secret (STORE_API_SECRET), rate-limited
import type { NextRequest } from 'next/server'
import { orderStatus } from '@/store/orderStatusLive'

export const dynamic = 'force-dynamic'

/**
 * `/api/store/order/<statusToken>`. An optional catch-all, so every address under /api/store/order (none, or more
 * than one segment) answers the status call's own JSON 404 rather than Next's HTML one: the website reads a JSON
 * 404 as "no such order" and anything else as "no answer". Only one segment can be a token.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token?: string[] }> }) {
  const parts = (await params).token ?? []
  return orderStatus(request, parts.length === 1 ? parts[0] : '')
}
