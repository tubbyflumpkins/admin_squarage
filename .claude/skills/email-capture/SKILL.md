---
name: email-capture
description: Use when touching the public subscribe endpoint the website's welcome-code popup calls (/api/email-capture/public/subscribe), its CORS, rate limit or key, the welcome discount made in Shopify, the welcome email sent through Resend, or the email_subscribers table
---

# Email capture

The website (`~/code/squarage`, `lib/emailCapture.ts`) shows a popup offering 10% off for an email address. Its browser code posts `{ email, consentMarketing }` with `X-API-Key` to `POST /api/email-capture/public/subscribe` on this site. The endpoint was the old admin's; it is rebuilt here with **exactly the same contract**, so the website works unchanged now that this admin has replaced the old one at the same address (the swap, 2026-12-15). Never change its address, request fields, statuses, JSON keys, messages, CORS headers, origins or environment variable names: the website reads them.

It is the only public, unauthenticated route in the app, and it writes to the database, can make a Shopify discount and can send an email. Treat every change as security work.

## Files

```
src/email-capture/validate.ts      checkEmail: the old validator's rules, messages and lists, in order (pure)
src/email-capture/request.ts       readJsonBody (8 KB cap; not JSON, too large or unreadable is UNREADABLE_BODY), clientIp
src/lib/rateLimit.ts               createRateLimit: 5 a minute per IP, fixed window, bounded to 10,000 IPs (shared with the pay page)
src/email-capture/cors.ts          allowedOrigins, corsHeaders: the old headers and origins
src/email-capture/subscribe.ts     handleSubscribe(input, deps): every branch of the old route; keyMatches
src/email-capture/discount.ts      createDiscountCode: the welcome discount in Shopify (makeCreateDiscountCode for tests)
src/email-capture/deadline.ts      withDeadline: a signal that aborts, and an answer by then whatever the call does
src/email-capture/welcomeEmail.email.ts  the welcome email's HTML, as the old admin renders it (an email template: the kit rule skips it)
src/email-capture/welcomeEmail.ts  subject, sender, welcomeEmailHtml (escapes the code); sendWelcomeEmail through Resend
src/app/api/email-capture/public/subscribe/route.ts   thin: reads the body, key, IP and user agent, calls handleSubscribe, adds CORS
public/images/logo_main.png        the logo the welcome email (and every one already sent) loads from this site
tests/e2e/email-capture.spec.ts    signed out only: the route's own 401, the preflight, a neighbour's middleware 401
```

## The contract

Every branch, in the order it is checked; `subscribe.test.ts` asserts each row:

| Branch | Status | Body |
|---|---|---|
| key unset or empty, header missing or wrong | 401 | `{ success: false, message: 'Unauthorized' }` |
| sixth request from an IP in a minute | 429 | `{ success: false, message: 'Too many requests. Please try again later.' }` |
| body not JSON, over 8 KB, unreadable, `null`, not an object, or no email (`message: 'Email is required'`), or an invalid email | 400 | `{ success: false, message, errorCode: 'INVALID_EMAIL' }` |
| disposable or test address | 400 | `{ success: false, message, errorCode: 'DISPOSABLE_EMAIL' }` |
| `consentMarketing` not a boolean | 400 | `{ success: false, message: 'Marketing consent is required' }` |
| no database | 500 | `{ success: false, message: 'Database connection error' }` |
| existing, consent changed | 200 | `{ success: true, message, isExisting: true }` (row updated) |
| existing, consent unchanged | 200 | `{ success: true, message, isExisting: true, discountCode? }`: the key is dropped when the stored code is `null` or `''` |
| new | 200 | `{ success: true, message: 'Successfully subscribed to newsletter', discountCode }`: the code, or `null` or `''` as stored; the key is dropped only for `PENDING` |
| unique-key race | 409 | `{ success: false, message: 'Email already exists' }` |
| anything else | 500 | `{ success: false, message: 'Internal server error' }` |

Every POST answer carries `Content-Type: application/json` and the CORS headers (plus `Vary: Origin`, new); OPTIONS answers 200 with the CORS headers and no body.

One known difference from the old route: a body that is not JSON, or is `null`, answered 500 (`Internal server error`) there and answers 400 (`Email is required`) here. The website always sends a JSON object, so it never sees either.

## Rules

- **Guard.** Line 1 of the route is `// public: …` and the path is in `PUBLIC_PREFIXES`; the route checks its own caller with `keyMatches` against `EMAIL_CAPTURE_API_KEY` (unset or empty refuses everything). Then the rate limit; only then is the body read.
- **Outside calls are injected** (`deps`), so tests never reach Shopify or Resend. Missing credentials, a refusal or a deadline (Shopify 15 s for all tries, Resend 10 s) behave as a failed call: `PENDING` stored, or no email. They never throw, and the answer never waits past the deadlines.
- **Logs** carry a short reason only: never an address, the key, a code, a token or an error's message.
- **The rate limit is in memory, per running instance**, as the old one was: on Vercel each instance counts on its own. A firewall rule is the place for a hard limit.
- **The table** `email_subscribers` is the old admin's, used in place; its shape never changes, and rows are written as the old route wrote them.
- **Nothing else of the email system is rebuilt**: no queue, no `email_sends` row, no templates table.

## Environment (names only)

`EMAIL_CAPTURE_API_KEY` (the website's `NEXT_PUBLIC_EMAIL_API_KEY`), `ALLOWED_ORIGINS` (comma-separated, not trimmed; unset means the old defaults, which do not include the website's www address), `SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_ADMIN_ACCESS_TOKEN`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_REPLY_TO`, and `DATABASE_URL`. Copy their values from the old admin's Vercel project at the swap; none exists locally, and none is to be added there.

## Traps

- Never send a valid key to a running server in a test or by hand: it writes a row, and can make a Shopify discount and send an email.
- The validator refuses `example.com` and the other test domains (as disposable). A local check through `handleSubscribe` needs a reserved domain it accepts, such as `squarage.example`, and must delete its rows.
- The Shopify Admin API version is the old one (`2024-10`), retired: Shopify serves its oldest supported version instead. `customerSelection` is deprecated there; check the mutation before Shopify removes it.

Carried over from the old contract on purpose (the owner's decision: changing them changes what the website receives). The key is public, in the website's browser bundle, so anyone holding it can:

- learn whether any address is subscribed, and read its stored discount code (a stored `PENDING` comes back as the code);
- create subscriber rows, one per new address, at 5 a minute per IP per instance, without end;
- mint Shopify codes at that rate (10% off, once per customer, usable by any customer for 30 days);
- trigger one welcome email to an address of their choosing;
- store any 50-character string as a subscriber's `discount_code` (the body's `discountCode`).
