// public: called by the website's welcome-code popup (the browser, or the website's server relaying it); checks X-API-Key itself
import type { NextRequest } from 'next/server'
import { allowedOrigins, corsHeaders } from '@/email-capture/cors'
import { discountDeps } from '@/email-capture/discount'
import { readJsonBody } from '@/email-capture/request'
import { subscriberIp } from '@/email-capture/subscriberIp'
import { handleSubscribe } from '@/email-capture/subscribe'
import { sendWelcomeEmail } from '@/email-capture/welcomeEmail'

// The function limit, in seconds: the welcome code (15 s in all, src/email-capture/discount.ts), then the welcome
// email (Resend, 10 s, src/mail/send.ts).
export const maxDuration = 30

// The website's popup calls this; its address, request and answers are the old admin's (the email-capture skill)

export async function OPTIONS(request: NextRequest) {
  const headers = corsHeaders(request.headers.get('origin'), allowedOrigins(process.env.ALLOWED_ORIGINS), { preflight: true })
  return new Response(null, { status: 200, headers })
}

export async function POST(request: NextRequest) {
  const headers = corsHeaders(request.headers.get('origin'), allowedOrigins(process.env.ALLOWED_ORIGINS))
  try {
    const answer = await handleSubscribe(
      {
        // Read only once the key and the rate limit have passed
        body: () => readJsonBody(request),
        apiKey: request.headers.get('x-api-key'),
        // The caller's own address, or the visitor's when the website's server relays the sign-up with the store's secret
        ip: subscriberIp(request.headers, process.env.STORE_API_SECRET),
        userAgent: request.headers.get('user-agent') || undefined,
      },
      // The code maker by DISCOUNT_CODES: Shopify's alone while it is unset, exactly as before
      { ...discountDeps(), sendWelcomeEmail, now: () => new Date() },
    )
    return new Response(JSON.stringify(answer.body), { status: answer.status, headers })
  } catch {
    console.error('Email capture: the request failed')
    return new Response(JSON.stringify({ success: false, message: 'Internal server error' }), { status: 500, headers })
  }
}
