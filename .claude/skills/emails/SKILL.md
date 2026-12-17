---
name: emails
description: Use when touching the customer's emails (order confirmation, shipped, the ones an order's page sends by a press: in production, built, ready for pickup, the receipt), STUDIO_TEXT_NUMBER, the one function that mails, MAIL_ALLOWED_TO, the order_emails rows and their states, adding a template, or the Emails tab (templates, the Sent log, subscribers and the CSV)
---

# Emails

A paid website order (a cart's, or a custom link's: `source` `custom_link`, lines with no product and no photo, fixed, free or pickup delivery; `orderMailLink.test.ts`) queues one `order_emails` row (kind `confirmation`, status `queued`); the sender sends it after the webhook has answered Stripe. A `shipped` row (one per shipment) is built the same way; it is queued when a label is bought or tracking added (A6, below).

## The one function

`sendMail` in `src/mail/send.ts` is the only code that imports `resend` (`src/mail/sendMail.test.ts` scans the source for it). Order: no `RESEND_API_KEY` gives `off`, nothing built; then the guard; then one send with a 10 s deadline, the message's idempotency key (and `X-Entity-Ref-ID`, which a message may fix so a retry is byte for byte the first request) and the sender and reply-to (`RESEND_FROM_EMAIL`, `RESEND_REPLY_TO`, else the studio's default). It never throws and returns `sent | held | off | failed`, each with a short reason that never holds an address. The welcome email goes through it too.

**The guard** (`src/mail/guard.ts`, pure): production for mail is `VERCEL_ENV === 'production'` AND `NODE_ENV === 'production'` (Stripe's and Shippo's guards read `VERCEL_ENV` alone; this one has no key prefix to fall back on, so a machine running `next dev` is never production for mail, whatever its settings file says). Outside production mail goes only to the one address in `MAIL_ALLOWED_TO` (trimmed, case-insensitive, one whole address: no list, no display name); unset or blank, nothing is sent. In production the variable is ignored. So a mail key on a laptop or a preview cannot reach a customer. Put the key on a machine only with `MAIL_ALLOWED_TO` set to your own address. A test machine never holds `VERCEL_ENV=production` (`vercel env pull` of production variables would put it there: do not).

## The sender and the states

`src/mail/orderMail.ts` (pure, the store and `sendMail` injected), `orderMailStatements.ts` (the two statements), `orderMailLive.ts` (this server's). `sendOrderEmail(id)`: no key: nothing is claimed. Otherwise one `update ... returning` claims the row (so two senders never both take it), the order is read as it is now, the template built, `sendMail` called with idempotency key `order-email/<row id>`, and the outcome recorded. A row whose order was refunded in full or cancelled before sending is not sent and says why (`failed`, "Not sent: ..."). A row whose order is gone cannot be claimed (the foreign key deletes it).

The status column holds only `queued`, `sent`, `failed` (never add one without a migration, which needs Dylan). The two states between are marks in `error` while the status stays `queued` (`src/mail/marks.ts`, read in words by `states.ts`):

| Shown | Status | `error` |
|---|---|---|
| Waiting | queued | empty |
| Sending | queued | `sending <time>` (a claim; one older than 10 minutes is a dead sender: the screen reads it as Waiting and offers Send now, which claims it again) |
| Held on this machine | queued | `Held: ...` (the guard refused the address; it is fine and sends in production) |
| Sent | sent | empty (`resend_id`, `sent_at` set) |
| Failed | failed | the short reason |

**Idempotency (Resend's docs, read 2026-12-16):** a key is honoured for 24 hours and is at most 256 characters; a retry with the same key and the same body returns the first response; the same key with a different body, or while the first request still runs, is a 409; a failed request is not stored. So `invalid_idempotent_request` can only mean a mail with this key already went out, and `sendMail` returns it as `sent` (no provider id): a row is never left `failed` for a mail that left, and never sent again under a new key. `concurrent_idempotent_requests` is a plain failure (the first is still running; Send again is safe later). Every attempt at a row uses the row's own key and its own `X-Entity-Ref-ID`, so "Send again" is byte for byte the first request unless the order changed, in which case the 409 above says it was sent. The outcome is recorded only while the row still holds the sender's own `sending <time>` mark.

**When it runs:** `POST /api/stripe/webhook` returns `paidOrderNumber` from `handleWebhook` when the event made an order; the route then calls `after(afterPayment(...))` from `next/server`, so the work starts once the response has gone and never changes it. The route also schedules, the same way and each in its own try/catch, the `later` work a payment hands over (a custom link's other Stripe sessions expired after its first payment). `afterPayment` never rejects. Nothing sends at any other time: opening the Emails tab sends nothing. The office presses **Send now** (waiting or held) or **Send again** (failed).

**A daily sweep** (not built; the plan allows one scheduled run a day) would need: a route behind a secret header (a cron route is public to the platform, so it checks `CRON_SECRET`), reading ids of `queued` rows with no mark or a stale `sending` mark (and not `Held:` rows, which only production should send), calling `sendRow` for each with a small cap per run, and an entry in `vercel.json`.

## The emails the office sends by a press

Four kinds are queued only by a person pressing a button on an order's page (`emailOrder` in `src/orders/emailActions.ts`, section `orders`): `in_production`, `built`, `ready_for_pickup` and `receipt`. **No step mails by itself**: moving an order, a build to-do ticked, a payment marked by hand never queue one. The kinds are `EMAIL_KINDS` in `orderMail.ts` (equal to the schema's `ORDER_EMAIL_KINDS`, held by `officeEmails.test.ts`; the column has no check, so a new kind needs no migration, only at most 20 characters). A row whose kind this code does not know is never sent ("Not sent: this kind of email is not known here.").

- **One statement queues** (`queueOfficeEmail`, `orderMailStatements.ts`): the row goes to the order's own email address as it is now (read in the statement, never a parameter). Nothing is written for an order that is gone, cancelled, has no email address, or, for a step's email, is not at that step now (the step read as the office reads it, `stepOf`; the SQL and the rule were held equal on a real database for every delivery and stored step). The action then calls `sendRow` on the row, so the answer is the sender's: "Sent.", "Held: ...", "Email is not set up on this machine." (the row then waits), or the reason.
- **A step's email goes once per order** (the unique index on `(order_id, kind)` where there is no shipment). Asked again, the row it has is sent if it still waits, was held or failed; once sent the answer is "That email is sent or being sent already."
- **The receipt can be sent again.** Each ask makes the order's one receipt row new: a new id, so a new idempotency key and a new send (Resend would answer a repeated key with the first send, or a 409 if the order changed meanwhile), the order's address now, waiting, its time now so it leads the log. The log therefore shows the last receipt only. A row being sent this minute is left alone.
- **Ready for pickup writes no address.** It asks for a reply, or a text to the studio's number: "Reply to this email or text us at (310) 555-0100 to pick a time." The number is the server setting `STUDIO_TEXT_NUMBER` (ten digits, a leading 1 allowed; shown by `textNumberOf`, `src/orders/customer.ts`). **It is never written in the repo.** With it unset, or not ten digits, the sentence is "Reply to this email to pick a time." Tests and the e2e run use `3105550100`. It is never built for an order that is not a pickup.
- **The receipt** says the lines, the totals, and how it was paid in words that name no company: "Paid Dec 5, 2026 in cash", "by bank transfer", "online" (Stripe or Shopify), a part refund as its own line, and "Not paid yet. Total due $X." for an order not paid (an unpaid order can be sent its receipt). The total is what Stripe took when Stripe paid it, else lines + shipping + tax less the discount. The words come from `customerPaymentOf` and `paymentWords` (`src/orders/customer.ts`), the same facts the website's order page is told.
- Like every order email, none is built for an order cancelled or refunded in full, with no `status_token`, or with `STORE_SITE_URL` unset. Every order made in the office gets its `status_token` as it is made (`newOrderRows`), and the steps backfill gives older ones theirs.

## Templates

The shipped email (A6, the `shipping` skill) is one row per shipment (`shipment_id`), queued when a label is bought or tracking added by hand with the tick box ticked, sent after the response; `buildOrderEmail` refuses a shipment that is `voided` or `buying` ("Not sent: the label was voided."), and the order page's Send now (`sendShippedNow`, Orders section) queues the row if it has none and refuses those too.

`src/mail/orderEmails.email.ts`: `confirmationEmail(data)`, `shippedEmail(data)`, `inProductionEmail`, `builtEmail`, `readyForPickupEmail` and `receiptEmail`, each writing the order's number as `#0102` (`orderNo`, the file's own), pure, plain data in (never a row), `{ subject, html, text }` out. It is an `*.email.ts` file, so the kit rule skips its markup and refuses any import in it: the helpers it needs are its own. The wordmark is a picture (`public/images/email/wordmark.png`, 2x, cut from the top band of `public/images/logo_main.png`, which is the website's `public/images/logo_main.png`), "Studio" is live text. The confirmation has a `note` slot (a paragraph under the greeting, unset), where the owner puts lead-time wording; no template promises a date or a number of days.

To add a template: write the pure function in a `*.email.ts` file with a test for its content, escaping (a `<script>` title, an `&` in an address), the text version, and no date promise; add its name to `TEMPLATES` and a sample to `src/mail/samples.ts` so the Emails tab shows it; send it only through `sendMail`.

## The Emails tab (`/emails`, section `emails`, admin only)

Templates (each rendered with an invented order in a phone or desktop frame, subject above; **Send me a test** sends it to the signed-in user's own address, subject starting `[Test] `, nothing written to `order_emails`), Sent (the log, newest first, 25 a page, `?sent=`), Subscribers (count, table, `?subscribers=`, **Export CSV** from `GET /emails/subscribers.csv`, behind the section, never cached, columns Email, Joined, Source). Subscribers are read only. The templates are `TEMPLATES` in `samples.ts`: Welcome, Order confirmation, In production, Built, Shipped, Ready for pickup, Receipt; the ready-for-pickup sample shows the server's `STUDIO_TEXT_NUMBER` as it will be sent (none set: a reply only). The log names each kind in words (`KIND_WORDS`) and writes the order as `#0102`. An order's page shows "Confirmation sent 12/16", "Receipt waiting", "Customer email failed" (`emailLine`, `mailStanding`), each linking here.

## Seeing an email locally

Open `/emails` and pick the template: the frame is the real HTML. To send one, set `RESEND_API_KEY` and `MAIL_ALLOWED_TO` (your own address) in `.env.local` yourself, and press Send me a test. With no key the answer is "Email is not set up on this machine." The e2e run blanks both, so nothing can leave it.
