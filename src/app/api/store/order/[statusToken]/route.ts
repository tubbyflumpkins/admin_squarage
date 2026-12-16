// public: the website's server asks what became of a checkout here; it checks its own bearer secret (STORE_API_SECRET), rate-limited
import type { NextRequest } from 'next/server'
import { orderStatus } from '@/store/orderStatusLive'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: { params: Promise<{ statusToken: string }> }) {
  return orderStatus(request, (await params).statusToken)
}
