---
name: email-capture
description: Use when touching the public subscribe endpoint the website's welcome-code popup calls (/api/email-capture/public/subscribe), its CORS, rate limit or key, the welcome discount made in Shopify or (DISCOUNT_CODES=stripe) as a Stripe promotion code, the welcome email sent through Resend, or the email_subscribers table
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
src/email-capture/discount.ts      createDiscountCode: the welcome discount in Shopify (makeCreateDiscountCode for tests); createStripeCode: the same as a Stripe promotion code (makeCreateStripeCode); discountCodesKind, discountDeps: which one the route hands in
src/email-capture/deadline.ts      withDeadline: a signal that aborts, and an answer by then whatever the call does
src/email-capture/welcomeEmail.email.ts  the welcome email's HTML, as the old admin renders it (an email template: the kit rule skips it)
src/email-capture/welcomeEmail.ts  subject, sender, welcomeEmailHtml (escapes the code; the link's form, `query` or `fragment`); sendWelcomeEmail through Resend
src/app/api/email-capture/public/subscribe/route.ts   thin: reads the body, key, address (subscriberIp) and user agent, calls handleSubscribe, adds CORS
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
- **Whose address a sign-up counts against, and the row keeps** (`subscriberIp`, its own file `subscriberIp.ts`, never `request.ts`: the middleware imports that one, and the bearer check needs `node:crypto`; 2026-12-21). The website in admin mode relays the popup's sign-up from its own server (its `/api/subscribe`), so no browser calls admin. The relay sends `X-API-Key` (the capture key, as the browser did), `Authorization: Bearer <the store's secret>` and `X-Store-Client-IP` (the visitor's address). **The header is believed when, and only when, the bearer is `STORE_API_SECRET`** (`bearerMatches` in `src/store/auth.ts`, `customerAddress` in `src/store/clientAddress.ts`: the checkout routes' own check): then the limit of five a minute and `ip_address` are the visitor's. Without the bearer, with a wrong one, with no secret set, or with a header that is no address, it is the caller's own address (`clientIp`), exactly as before: the browser's call, which the Shopify-mode site still makes. The bearer changes nothing else: a wrong bearer is not a 401 here, and the capture key is still what lets a request in. Tests: `request.test.ts`, the route's own `route.test.ts`, and `tests/e2e/email-capture.spec.ts` (the limit per visitor, on the real route, with a body that is refused before any read).
- **The rate limit is in memory, per running instance**, as the old one was: on Vercel each instance counts on its own. A firewall rule is the place for a hard limit.
- **Which code** (`DISCOUNT_CODES`, read at each request): unset, empty or anything but the exact word `stripe` is **`shopify`**, and the route then hands in the Shopify maker alone: the call is exactly what it always was (no existing test changed when Stripe was added). With `stripe` the route also hands in `createStripeCode`, used in its place: one promotion code under `STRIPE_WELCOME_COUPON` (`src/payments/stripe.ts`'s `createPromotionCode`, the only way to Stripe), text `WELCOME10-` and six, 15 s for all tries, 30 days from now, **no `max_redemptions`** (Stripe counts a use when Pay is pressed, paid or not; the paid webhook switches the code off instead: the storefront skill, "Discount codes"), and **the subscriber row's id as its only metadata, never the email** (the maker is not given the email at all). A text that is already an active code is refused by Stripe with a 400 that carries no `code` and no `param`, only words, and the words are never read: **only that bare 400** is tried again with a new text, three tries in all. A 400 that names a code or a param (a coupon past its date, a bad `expires_at`) is a refusal: one try, `PENDING`, and the log line carries the error's kind, code, param and status (`refusalOf`), never Stripe's words. The promotion code's id is stored beside the code. No coupon set, no key, a coupon Stripe does not know, a refusal or no answer in time: `PENDING`, as with Shopify. A `PENDING` subscriber is left alone: no code is made for them later.
- **The welcome email's link** (Shop Now) carries the code. **Both forms go to the website's products page, a page that exists** (ruled in the final fix wave, 2026-12-21: the old admin's link, `https://squarage.com/collections?discount=<code>`, went to a page the website does not have). A Shopify code: `https://www.squarage.com/products?discount=<code>`, and the email is the old admin's rendering byte for byte but for that link's host and path (`welcomeEmail.test.ts` holds the old template's digest, the one replacement, and the new digest; the generated template `welcomeEmail.email.ts` is never edited, `welcomeEmailHtml` swaps the link). **A code made at Stripe: `https://www.squarage.com/products#discount=<code>`.** The code rides in the fragment, which never reaches a server, a Referer or the page's data (the website reads both forms), and the host is the site's canonical one (every absolute address uses www; the bare host only redirects). With the fragment form the footer's Website link takes www too (a Shopify code's email keeps the bare host there: every other byte stays); nothing else of the email differs, and the idempotency key is the code either way. `handleSubscribe` names `fragment` only when a promotion code was made (the row holds its id); otherwise it calls `sendWelcomeEmail(to, code)` with the two arguments it always had. **The Emails tab's Welcome sample and its test send follow `DISCOUNT_CODES`** (`welcomeLinkOf`, `discount.ts`): under `stripe` they show the fragment form, so the owner reads what is sent. If Resend's click tracking is on for the sending domain, Resend rewrites the link and the whole of it passes through Resend: keep it off (the go-live checklist, 2D).
- **The table** `email_subscribers` is the old admin's, used in place, and rows are written as the old route wrote them. One column was added (migration `0007`, on the lead's ruling of 2026-12-20): `stripe_promotion_code_id`, null on every row but one that holds a Stripe code, unique where set. The paid webhook finds a code's text by it (the storefront skill, "Discount codes"). Because the schema declares it, **migration `0007` goes on a database before this code runs on it, whatever `DISCOUNT_CODES` says**: drizzle names every declared column in an insert, the Shopify path's too, so without the column every new subscribe answers 500. On Production that ties the migration to the merge to `main`, not to the Stripe switch.
- **The body's `discountCode`** is the old route's field; the website sends none. **With Shopify codes** it is read as it always was: stored on a new row that does not consent, and written on a consent change. **With `DISCOUNT_CODES=stripe` it is not read at all** (ruled 2026-12-21; `handleSubscribe` knows by `createStripeCode` being handed in): a code is Stripe's or there is none, so a new row that does not consent holds `null` and a consent change keeps the stored code. Under either setting **a row that holds a promotion code id keeps its code** (the id would otherwise name a text the row does not hold, and a paid order would record the caller's text).
- **One address, one row read.** The lookup matches the stored address trimmed and without case, takes the **oldest** row (`created_at`, then `id`) and one only; the consent update names that row by its id. Two old rows that differ only in case or spaces are never both rewritten, and which one answers is never the database's choice. Labs reads this database too and does not know the column, which is nullable and has no default to trip it.
- **Nothing else of the email system is rebuilt**: no queue, no `email_sends` row, no templates table.

## Environment (names only)

`EMAIL_CAPTURE_API_KEY` (the website's `NEXT_PUBLIC_EMAIL_API_KEY`), `ALLOWED_ORIGINS` (comma-separated, not trimmed; unset means the defaults: the old route's three, and the website's www address, `https://www.squarage.com`, added in the final fix wave), `SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_ADMIN_ACCESS_TOKEN`, `DISCOUNT_CODES` (`shopify` or `stripe`; unset is `shopify`), `STRIPE_WELCOME_COUPON` (the coupon's id, of the same Stripe mode as `STRIPE_SECRET_KEY`; only read with `stripe`), `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_REPLY_TO`, and `DATABASE_URL`. Production's values were carried from the old admin's Vercel project at the swap. Locally the capture is off unless it is being tested by hand (next paragraph); a production value of any of these never goes in `.env.local`.

**Testing the popup locally.** The website's `npm run dev:storefront` posts the popup's sign-up to the local admin (the origin it reads products from) with a **made-up key**, never the website's own key and never production (the site's `scripts/devStorefrontEnv.mjs`). For the local admin to take it, its `.env.local` needs two names: `EMAIL_CAPTURE_API_KEY`, the same made-up key (the site's script holds a fixed one and takes another from its shell's `LOCAL_EMAIL_CAPTURE_KEY`), and `ALLOWED_ORIGINS`, holding the local site's origin exactly as the browser sends it (`127.0.0.1` and `localhost` are different origins; unset allows only the old defaults). With `DISCOUNT_CODES=stripe` and the sandbox's `STRIPE_WELCOME_COUPON` there too, a sign-up writes a row on the copy and makes a promotion code in the sandbox; the welcome email passes the mail guard, so outside production it reaches only `MAIL_ALLOWED_TO`. Without the key every sign-up answers 401; without the origin the browser refuses the answer. No value is written here or in any doc. The e2e run reads none of this (Traps).

## Traps

- Never send a valid key to a running server in a test or by hand: it writes a row, and can make a Shopify discount and send an email. Two exceptions: the local popup test above (a made-up key, the copy, the sandbox), and the e2e run, whose capture settings are pinned and never the machine's (`E2E_CAPTURE_ENV`, `scripts/e2eEnv.ts`): the key and the origins are invented, the Shopify names are blank so no shop can be reached, mail is off, the main server makes no code at all (`DISCOUNT_CODES` blank, a subscriber is stored `PENDING`) and the **second** server makes its codes at the fake Stripe (`E2E_CODES_ENV`); `tests/e2e/discount.spec.ts` deletes the rows. A new name the capture reads gets a pin there too.
- The validator refuses `example.com` and the other test domains (as disposable). A local check through `handleSubscribe` needs a reserved domain it accepts, such as `squarage.example`, and must delete its rows.
- The Shopify Admin API version is the old one (`2024-10`), retired: Shopify serves its oldest supported version instead. `customerSelection` is deprecated there; check the mutation before Shopify removes it.

Carried over from the old contract on purpose (the owner's decision: changing them changes what the website receives). The key is public, in the website's browser bundle, so anyone holding it can:

- learn whether any address is subscribed, and read its stored discount code (a stored `PENDING` comes back as the code);
- create subscriber rows, one per new address, at 5 a minute per IP per instance, without end;
- mint Shopify codes at that rate (10% off, once per customer, usable by any customer for 30 days), or with `DISCOUNT_CODES=stripe` Stripe promotion codes (10% off, 30 days, switched off once an order is paid with one);
- trigger one welcome email to an address of their choosing;
- with Shopify codes only, store any 50-character string as a subscriber's `discount_code` (the body's `discountCode`; the website sends none, the field is the old route's), except on a row that holds a Stripe promotion code id, which keeps its code. With `DISCOUNT_CODES=stripe` the field is not read.
