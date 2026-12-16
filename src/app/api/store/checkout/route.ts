// public: the website's server starts a checkout here; it checks its own bearer secret (STORE_API_SECRET), rate-limited
import type { NextRequest } from 'next/server'
import { startCheckout } from '@/store/checkoutLive'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  return startCheckout(request)
}
