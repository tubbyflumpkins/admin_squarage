// public: the website's server asks for a checkout's delivery offers here; it checks its own bearer secret (STORE_API_SECRET), rate-limited
import type { NextRequest } from 'next/server'
import { quoteShipping } from '@/store/checkoutLive'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: Promise<{ checkoutId: string }> }) {
  return quoteShipping(request, (await params).checkoutId)
}
