---
name: email-capture
description: Use when touching the public subscribe endpoint the website's welcome-code popup calls (/api/email-capture/public/subscribe), its CORS, rate limit or key, the welcome discount made in Shopify, the welcome email sent through Resend, or the email_subscribers table
---

# Email capture

The website (`~/code/squarage`, `lib/emailCapture.ts`) shows a popup offering 10% off for an email address. Its browser code posts `{ email, consentMarketing }` with `X-API-Key` to `POST /api/email-capture/public/subscribe` on this site. The endpoint was the old admin's; it is rebuilt here with **exactly the same contract**, so the website works unchanged when this admin replaces the old one at the same address. Never change its address, request fields, statuses, JSON keys, messages, CORS headers, origins or environment variable names: the website reads them.

It is the only public, unauthenticated route in the app, and it writes to the database, can make a Shopify discount and can send an email. Treat every change as security work.

## Files

```
src/email-capture/validate.ts      checkEmail: the old validator's rules, messages and lists, in order (pure)
src/email-capture/request.ts       readJsonBody (8 KB cap; not JSON, too large or unreadable is UNREADABLE_BODY), clientIp
src/email-capture/rateLimit.ts     createRateLimit: 5 a minute per IP, fixed window, bounded to 10,000 IPs
src/email-capture/cors.ts          allowedOrigins, corsHeaders: the old headers and origins
src/email-capture/subscribe.ts     handleSubscribe(input, deps): every branch of the old route; keyMatches
src/email-capture/discount.ts      createDiscountCode: the welcome discount in Shopify (makeCreateDiscountCode for tests)
src/email-capture/welcomeEmail.ts  the welcome email's subject, sender and HTML; sendWelcomeEmail through Resend
src/app/api/email-capture/public/subscribe/route.ts   thin: reads the body, key, IP and user agent, calls handleSubscribe, adds CORS
public/images/logo_main.png        the logo the welcome email (and every one already sent) loads from this site
tests/e2e/email-capture.spec.ts    signed out only: the route's own 401, the preflight, a neighbour's middleware 401
```

## The contract

The task 10 report (`.superpowers/sdd/2026-12-07-admin-stage-2-office-tools/task-10-report.md`) has the full table; `subscribe.test.ts` asserts it row by row. In short, in this order:

| Branch | Status | Body |
|---|---|---|
| key unset or empty, header missing or wrong | 401 | `{ success: false, message: 'Unauthorized' }` |
| sixth request from an IP in a minute | 429 | `{ success: false, message: 'Too many requests. Please try again later.' }` |
| bad body or invalid email | 400 | `{ success: false, message, errorCode: 'INVALID_EMAIL' }` |
| disposable or test address | 400 | `{ success: false, message, errorCode: 'DISPOSABLE_EMAIL' }` |
| `consentMarketing` not a boolean | 400 | `{ success: false, message: 'Marketing consent is required' }` |
| no database | 500 | `{ success: false, message: 'Database connection error' }` |
| existing, consent changed | 200 | `{ success: true, message, isExisting: true }` (row updated) |
| existing, consent unchanged | 200 | `{ success: true, message, isExisting: true, discountCode? }` |
| new | 200 | `{ success: true, message: 'Successfully subscribed to newsletter', discountCode? }` |
| unique-key race | 409 | `{ success: false, message: 'Email already exists' }` |
| anything else | 500 | `{ success: false, message: 'Internal server error' }` |

Every POST answer carries `Content-Type: application/json` and the CORS headers; OPTIONS answers 200 with the CORS headers and no body.

## Rules

- **The guard.** Line 1 of the route is `// public: …`, so the guards check lets it through, and the path is in `PUBLIC_PREFIXES`, so the middleware does. Its neighbours (`/api/email-capture/admin/…`) stay behind sign-in. The route checks its own caller: `keyMatches` against `EMAIL_CAPTURE_API_KEY`. An unset or empty key refuses everything; compared as digests in constant time. The key is public (it ships in the website's browser bundle), so it only keeps out casual callers.
- **The outside calls are injected** (`deps`): tests never reach Shopify or Resend. Without their environment variables the code behaves as a failed call: no code (`PENDING` stored) or no email; it never throws.
- **Order of a new subscriber:** a code is made only with consent; the row is inserted; only then, with consent and a real code, one welcome email. A failed send is logged and does not change the answer. Resend gets the code as its idempotency key.
- **Logs** carry a short reason only: never an address, the key, a discount code, a token or an error's message (a database error's message holds the query's parameters).
- **The rate limit is in memory, per running instance**, as the old one was: on Vercel each instance counts on its own, so the real limit is 5 a minute per IP per instance. A firewall rule is the place for a hard limit.
- **The table** `email_subscribers` is the old admin's, used in place; its shape never changes. Rows are written as the old route wrote them (`randomUUID` ids, timestamps without zone), so the old admin's pages still read them.
- **Nothing else of the email system is rebuilt**: no queue, no `email_sends` row, no templates table. The welcome email's HTML is the old React Email template rendered once and copied; `welcomeEmail.test.ts` checks its digest. Every `<` in it is written `<`, because the kit rule's scanner reads raw text.

## Environment (names only)

`EMAIL_CAPTURE_API_KEY` (the website's `NEXT_PUBLIC_EMAIL_API_KEY`), `ALLOWED_ORIGINS` (comma-separated, not trimmed; unset means the old defaults, which do not include the website's www address), `SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_ADMIN_ACCESS_TOKEN`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_REPLY_TO`, and `DATABASE_URL`. Copy their values from the old admin's Vercel project at the swap; none exists locally, and none is to be added there.

## Traps

- Never send a valid key to a running server in a test or by hand: it writes a row, and can make a Shopify discount and send an email.
- The validator refuses `example.com` and the other test domains (as disposable). A local check through `handleSubscribe` needs a reserved domain it accepts, such as `squarage.example`, and must delete its rows.
- The Shopify Admin API version is the old one (`2024-10`), retired: Shopify serves its oldest supported version instead. `customerSelection` is deprecated there; check the mutation before Shopify removes it (stage 5 replaces Shopify with Stripe).
