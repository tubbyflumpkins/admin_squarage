# Storefront: the website and labs' links on Stripe, with admin as the backend

Design, 2026-12-16. Brought up to the code on 2026-12-21, after the whole-branch review (the contracts review's M9): where this document and the code differed, the code was right and the document changed. Status: built, reviewed and joined on one `storefront` branch in each of three repos, and run on one Mac. **Nothing here is live.** Going live is the owner's, step by step, by `docs/go-live-checklist.md`. Shopify stays on until then, and each switch, left unset, is the rollback.

## Intent

The website (`squarage.com`) takes every product, photo, cart and checkout from Shopify, and labs makes a Shopify draft order for every custom link. The owner is leaving Shopify for Stripe. This project makes admin the backend for both: a product feed the website reads, one checkout at `squarage.com/checkout` that carts and custom links both pay through, shipping priced by carrier, orders in admin with tracking, and customer emails.

**Goals.** A full test version on one Mac: products and photos from admin; a cart; a checkout page in the site's own design; live shipping prices; tax; a paid order in admin; a confirmation email; an order page for the customer; a custom link paid the same way; a label bought in admin and a shipped email.

**Not goals (first test version).** Going live. The express wallet button. Bank debit on website carts. Text notifications. Moving admin's own payment links off `/pay`. (Discount codes stood in this list as "required before go-live". They are built: "Discount codes" below.)

**It would be a failure if** a customer could pay without a shipping charge, a price could come from the browser, an order could exist that was never paid, a secret or a client secret reached a log, or the site with its switch off behaved any differently from today.

## Decided by the owner

- Checkout is `/checkout` on squarage.com, in the site's design; only the payment fields are Stripe's.
- Shipping prices from Shippo, from a box size and weight per product; a product can be freight with one flat price.
- Labels are bought in admin; tracking fills in; the shipped email goes out.
- Customers only ever see squarage.com. A custom link's Pay Now uses the same checkout.
- Admin gets an Emails tab showing the templates, headed by the Squarage wordmark with "Studio".
- Purchase tracking for Meta and Google: wanted if it can be built. (Built: "Purchase events" below.)

## Approaches considered

1. **Stripe's hosted or embedded Checkout for the website too** (what admin's `/pay` uses). Least code, but the page is Stripe's, the address step is Stripe's, and carrier rates would need Stripe's own shipping hooks. Rejected: the owner wants the site's own page.
2. **Payment Intents with our own tax and totals.** Full control, but we would own tax calculation, totals and every payment state. Rejected: more to get wrong on a money path.
3. **Checkout Sessions in `ui_mode: 'elements'` with server-only shipping (chosen).** Stripe keeps the session, the totals and the tax; our page draws everything; only our server can set the address and the offers. The spike proved it on the sandbox.

## The shape

```
browser ─> squarage.com                       admin                                   outside
           product pages  ── site server ──>  GET  /api/store/catalog
           cart (in the browser)
           /checkout      ── site server ──>  POST /api/store/checkout                 ─> Stripe (session)
             address      ── site server ──>  POST /api/store/checkout/<id>/shipping   ─> Shippo, Stripe (update)
             pay (Stripe's fields) ──────────────────────────────────────────────────> Stripe
           /checkout/done, /order/<token> ──> GET  /api/store/order/<statusToken>
                                              POST /api/stripe/webhook  <──────────── Stripe
                                                makes the order, queues the email    ─> Resend
labs: makes a link with no Shopify; reads `orders` to see which option was paid
```

The browser never talks to admin. The site's server does, with `Authorization: Bearer <secret>` (admin: `STORE_API_SECRET`; the site: `ADMIN_STORE_URL`, `ADMIN_STORE_SECRET`, server only) and the customer's address in `X-Store-Client-IP`, which admin trusts only with the right secret and uses only for rate limits. Admin also needs `STORE_SITE_URL` (the site's origin, for `return_url` and for links in emails).

## Part 1. The product feed

`GET /api/store/catalog`. 200 with the JSON below; 401 without the right secret; 503 `{ "problem": "retry" }`. One call returns everything. Admin may cache 60 seconds. Only products with "On the website" on; a variant not for sale is present with `availableForSale: false`.

```ts
type Feed = {
  version: 1
  generatedAt: string
  collections: Array<{ handle: string; title: string; productHandles: string[] }>   // display order
  products: FeedProduct[]
}
type FeedProduct = {
  id: string; handle: string; title: string; description: string; productType: string; tags: string[]
  createdAt: string; updatedAt: string
  availableForSale: boolean                       // true when any variant is
  collections: Array<{ handle: string; title: string }>
  sizeText: string
  options: Array<{ id: string; name: string; values: string[] }>   // 0 to 2
  variants: Array<{
    id: string; title: string                     // values joined ' / '; 'Default Title' with no options
    availableForSale: boolean; priceCents: number
    selectedOptions: Array<{ name: string; value: string }>
    imageId: string | null
  }>
  images: Array<{
    id: string; src: string                       // absolute, loads with no sign-in, stable per photo
    alt: string; width: number; height: number
    role: 'photo' | 'dimensions'
    variantId: string | null
    optionValues: string[]                        // option values this photo shows
  }>
}
```

Rules (from the first build and its review):

1. A product with no options: `options: []`, one variant titled `Default Title` with `selectedOptions: []`.
2. `src` paths are opaque: built from the photo's id, never from a file name.
3. Saving a photo whose Alt names an option value not among its `optionValues` shows a warning.
4. Within one product, no option value may be contained in another; admin refuses it on save.
5. The site reads the photo host at build time (`ADMIN_PHOTO_ORIGIN`, else `ADMIN_STORE_URL`).
6. The site's adapter writes the legacy `altText` as the word `dimensions` (when `role` is `dimensions`), each of `optionValues`, then `alt`, each trimmed, joined by single spaces.
7. One switch on the site: `NEXT_PUBLIC_CATALOG_SOURCE`, `shopify` (default) or `admin`.
8. When admin cannot answer, the site serves the last good feed, caches the failure 30 seconds, and never lets an empty or malformed feed replace a good one. Prices are read again by admin at checkout, so a stale shop is safe to browse.

While the photo store is suspended, `src` is admin's own copy of the photo (the repo backup), served without sign-in for this purpose only.

## Part 2. Checkout

### Principles

- **A cart is a `checkouts` row, not an order.** It mints the order's id up front. The order is inserted by the webhook, from the row's frozen lines, when Stripe says paid.
- **Prices never come from the browser.** The site sends variant ids and quantities. Admin prices them and freezes the lines.
- **Money shown on the page comes from Stripe's session** (`session.total`), never from our own sums. Tax is never computed or assumed by us.
- **The address and the offers always go to Stripe in one update.** Never an address alone: the spike paid a session that had an address and no shipping option, with no shipping charged.
- **The client secret is a bearer.** It goes only to the cart's own browser through the site's server, never into a log, an address or an error.

### The calls

```
POST /api/store/checkout
  { checkoutId?: string,
    source: { kind: 'cart', lines: Array<{ variantId: string, quantity: number,
                                           unitCents?: number }> }   // a hint only, see below
          | { kind: 'link', token: string, option: number },         // option: the option's NUMBER in labs
          | { kind: 'order', token: string },                        // an office order's pay token: its own section, "Paying an office order on the site"
    delivery: 'ship' | 'pickup',
    contact?: { name?: string, email?: string, phone?: string } }
  → 200 { checkoutId, statusToken, clientSecret,
          publishableKey,                 // admin's, so the site's key can never disagree with admin's mode
          expiresAt, delivery,
          lines: Array<{ variantId|null, title, variantTitle, quantity, unitCents, lineCents, imageSrc|null }>,
          subtotalCents,
          changes: Array<{ variantId: string | null, reason: 'gone' | 'price' | 'quantity' }>,
          shipping: { mode: 'calculated' | 'fixed' | 'free' | 'pickup', amountCents?: number },
          shipTo: ShipTo | null,          // what was stored earlier, so a reload can show it
          contact: { name: string | null, phone: string | null },   // the row's own; never the email
          options: Offer[], selectedId: string | null }
  → 401 { problem: 'unauthorized' }            // the bearer secret
  → 404 { problem: 'not_found' }               // a link only: see below
  → 409 { problem: 'closed', statusToken? }    // already paid: show the order
  → 422 { problem: 'empty' | 'invalid' }       // nothing left to buy, or a bad body
  → 429 | 503 { problem: 'retry' }
```

- **`unitCents` in the request is a hint, never a price.** It is the price the site showed. Admin prices every line from the catalog and uses the hint only to say "the price changed" (`changes[].reason: 'price'`). A request without it is priced the same.
- **A link that cannot be paid is 404 `not_found`,** one body for all of: an unknown token, a revoked link or option, an option that does not exist, a currency other than USD, a price that cannot be read. It also ends that link's open checkouts.
- **`changes[].variantId` is `null` for a link:** a link has no variant. A link's only change is `{ variantId: null, reason: 'price' }`, when its price moved since the checkout was made.
- **`contact` is the name and phone the checkout's row holds** once this call's write is in, on every 200, for a cart and a link. A reloaded page fills an empty Full name and phone from it: a delivery's name also comes back in `shipTo`, a pickup has no `shipTo`. A new link checkout's name is the link's customer unless the request typed one. It never carries the email.
- **`closed`'s `statusToken`** is sent only to a request whose `checkoutId` is the checkout that was paid. A caller holding only a link's token gets `closed` with none. A link whose order was cancelled stays `closed`: it cannot be paid again, and a new link is made.
- **No code and no discount amount in any call.** A cart's session is made with `allow_promotion_codes`, a link's never; the customer's code goes from the page to Stripe.js alone ("Discount codes" below).

- No `checkoutId`, or one that is unknown or expired: a new checkout and a new Stripe session.
- An open `checkoutId`: the same checkout. Changed lines update the session's `line_items` (and, when an address is stored, the offers again, in the same Stripe update). A changed `delivery` expires the session and makes a new one of the other shape (a pickup-shaped session cannot become a delivery), so `clientSecret` may differ from the last answer. `contact` is stored on the row.
- `lines` in the answer are what admin froze: a variant that is gone or not for sale is dropped and named in `changes`; a price that differs from what the site showed is named too (the site shows "the price changed").
- A checkout lives 4 hours (`expires_at` on the session and the row). The cart outlives it in the browser.

```
POST /api/store/checkout/<checkoutId>/shipping
  { name: string, phone?: string,
    address: { line1, line2?, city, state, postal_code, country: 'US' } }
  → 200 { options: Offer[], selectedId,
          totals: { subtotalCents, discountCents, shippingCents, taxCents, totalCents } }
          // discountCents is Stripe's own figure (0 with no code); subtotalCents is before it, totalCents after it
  → 200 { options: [], problem: 'no_rates', clientSecret? }
  → 422 { problem: 'address', fields: string[] }
  → 409 { problem: 'expired' | 'closed' | 'pickup' }
  → 429 | 503 { problem: 'retry' }

type Offer = { id: string,                       // Stripe's shipping rate id for THIS answer
               kind: 'local_delivery' | 'carrier' | 'freight' | 'fixed' | 'free',
               label: string, amountCents: number, minDays?: number, maxDays?: number }
```

- One Stripe update carries the address and up to five offers. The first offer is the one Stripe selects, so the order is: local delivery when the address qualifies, then the others by price. Every update makes new rate ids and re-selects the first; ids from an earlier answer are refused by Stripe.
- Admin stores the address, the offers with their Stripe ids, and what that update answered (`amount_total`, tax, shipping) in `checkouts.offers`.
- **No rates** (Shippo cannot price it, or it failed): no payment may be possible. If the session never had an address it is left alone (it cannot be confirmed). If it had one, admin expires that session and makes a new one, and the answer carries the new `clientSecret`. The page says: "We couldn't price shipping to this address. Contact us."
- Rate limit per checkout and per address: every call is a Shippo call too ("Rate limits" below).

```
GET /api/store/order/<statusToken>
  request header, optional:  X-Store-Order-Version: 2     // the receipt page sends it; only then can an order be 'unpaid'
  → { state: 'open' }                             // not paid; back to checkout
  → { state: 'confirming' }                       // Stripe says paid, the order is not made yet
  → { state: 'expired' }
  → { state: 'paid' | 'shipped' | 'delivered' | 'refunded' | 'cancelled' | 'unpaid', number,
      placedDay, payment, steps,                  // the receipt and the tracker: the section below
      lines, subtotalCents, discountCents, shippingCents, taxCents, totalCents,
      delivery: 'shipping' | 'local_delivery' | 'pickup', shipTo: { city, state } | null,
      shipments: Array<{ carrier, trackingNumber, trackingUrl, status }> }
  → 404 { problem: 'not_found' }
```

`state: 'unpaid'` is answered only with the header exactly `2`; without it such an order is the 404. `discountCents` is what a code took off (0 with none), and `totalCents` is after it. The page is the receipt for every order, an office order (cash, a transfer, a payment link) too. All of it is in the section below.

The return address says nothing: a paid and an unpaid return from Klarna arrive identically. The done page asks this call. While the row is open and unpaid in the database, admin asks Stripe for the session's status (cached a few seconds per checkout) to tell `open` from `confirming`. Only the webhook makes the order.

#### The order answer since the orders redesign (2026-12-17): the receipt and the tracker

The website's `/order/<token>` page is the customer's receipt, for every order: a website order, and one made in the office (cash, a bank transfer, a payment link). Every order now has a `statusToken`. The call, its bearer secret, its rate limits, `X-Store-Client-IP`, the JSON 404 and the three checkout states (`open`, `confirming`, `expired`) are unchanged. The order answer changes in three ways. All of it is additive: a caller that reads only the old keys keeps working.

**1. Three new keys on every order answer** (sent to every caller, whatever header it sends):

```ts
placedDay: string                    // 'YYYY-MM-DD', the day the order was placed, in the studio's time
payment: {
  status: 'paid' | 'unpaid' | 'refunded',   // 'refunded' only when everything Stripe took was given back
  day: string | null,                // 'YYYY-MM-DD' it was paid, in the studio's time; null when not paid
  how: 'cash' | 'transfer' | 'online' | null,   // 'online' is a card or a wallet through the website or a payment link;
                                     // null when not paid, or when an old order does not say
  refundedCents: number              // 0 when nothing was refunded; a part refund leaves status 'paid'
}
steps: Array<{
  key: 'placed' | 'in_production' | 'built' | 'shipped' | 'ready_for_pickup' | 'delivered' | 'picked_up',
  label: string,                     // ready to show: 'Order placed', 'In production', 'Built', 'Shipped',
                                     // 'Ready for pickup', 'Delivered', 'Picked up'
  reached: boolean,
  day: string | null                 // 'YYYY-MM-DD' the step was reached; null when not reached, or reached on a day that was not recorded
}>
```

- `steps` is the whole row to draw, in order, for this order's `delivery`: `shipping` has placed, in_production, built, shipped, delivered; `pickup` has placed, in_production, built, ready_for_pickup, picked_up; `local_delivery` has four: placed, in_production, built, delivered. Every step up to the one the order is at has `reached: true`; the current step is the last one reached. Draw the labels as sent; do not derive the row from `delivery`.
- `steps` is `[]` for an order that is cancelled or refunded in full: draw no tracker, the `state` says why.
- `payment.how` never names a company. Suggested words: "Paid Dec 5, 2026 in cash", "by bank transfer", "online"; with `how: null`, "Paid Dec 5, 2026". A part refund: "Refunded $X" under it.
- A step never promises a date. There is no estimated day in the answer.

**2. `state` is read from the order's step**, not from its shipments, and stays one of the same words: `refunded` (first, as before), `cancelled`, `delivered` (the step is delivered or picked_up), `shipped` (the step is shipped), else `paid`. A pickup that is ready for pickup is `paid`: nothing has shipped, and `steps` says the rest. `shipments` is unchanged (live shipments only) and still carries the tracking.

- A label bought, tracking added, or a delivery marked done moves the step in the same write, so `state` and `shipments` still change together. The office can also set a step by hand: an order may be `shipped` or `delivered` with `shipments: []`, and the page must draw that without tracking.
- An order whose step was never stored (one from before the redesign that the one-time backfill has not reached) is answered by the old rule, from its shipments. The website cannot tell and need not.
- A Stripe payment on an order that was paid another way (cash, a transfer) is not the order's: it is never `totalCents`, never `payment.refundedCents`, and its refund never makes the order `refunded`. For every order Stripe was paid for, nothing changes.

**3. An order that is not paid is answered only to a caller that asks for it.** The request header is:

```
X-Store-Order-Version: 2
```

- With the header exactly `2`: an order that is not paid (and not cancelled) is answered like any other, with `state: 'unpaid'`, `payment.status: 'unpaid'`, `payment.day: null`, `payment.how: null`, and `totalCents` the total due (lines + shipping + tax - discount). `'unpaid'` is the sixth word of `state` and only such an order has it. Its `steps` are sent like any order's (the office may move an order before it is paid).
- Without the header, or with any other value: such an order is the JSON 404 `not_found`, as today, so a page built before this never shows an unpaid order as paid.
- A cancelled order that was never paid is answered to every caller, as before, with `state: 'cancelled'` and `payment.status: 'unpaid'`.
- Everything else is the same with or without the header.

The rest of the answer is as it was: `number` (a plain number; the website writes it as it likes, admin and the emails write `#0102`, at least four digits), `lines` (each `{ title, variantTitle, quantity, unitCents, lineCents, imageSrc }`; an order made in the office has lines with `variantTitle: ''` (an empty string, never null) and `imageSrc: null`), `subtotalCents`, `discountCents`, `shippingCents`, `taxCents`, `totalCents` (what Stripe took when Stripe paid it, else lines + shipping + tax - discount), `delivery`, `shipTo: { city, state } | null`, `shipments`. **Never** the name, the email, the phone, the street, the ZIP, a payment id or any id but the order's number.

A receipt therefore has: the number and `placedDay`; the lines with their pictures; the four amounts and the total; `payment` (whether, when and how); where it goes (`delivery`, `shipTo`); the tracker (`steps`) and the tracking (`shipments`).

The office can email this page's link to the customer (the receipt email, and the emails about a step), so the page may be opened long after the order was placed, by an order that never went through the website's checkout. The receipt email can be sent again; the office's Emails tab shows the last time a receipt was sent, not each send.

**Ship gate (decided 2026-12-17).** Admin's orders redesign goes to production only together with the website's page that sends the header: until the website asks with `X-Store-Order-Version: 2`, the link the office gives for an unpaid order opens the website's not-found page.

### Paying an office order on the site (ruled 2026-12-21)

Dylan: "payments should all be made on squarage.com. i dont want anyone to even see admin.squarage.com even exsits". A payment link for an order typed in the office reads `https://www.squarage.com/pay/<token>` and is paid on the website's own page, with Stripe's card fields, as a custom link is. This section is the contract between the site's server and admin. **Status: the contract. It is marked "as built" when the code is in.**

**What it is, in one paragraph.** The order already exists in admin, with its lines, its typed delivery amount and its one pay token. Nothing is frozen into a `checkouts` row and no second order is ever made: the site asks admin for the order's **one Stripe session**, in the website's shape (`ui_mode: 'elements'`), which admin keeps on the order exactly as `/pay` keeps its own. The payment is recorded by the `/pay` path of the webhook, on the order's own id. So every money rule of `/pay` holds unchanged: the amount is the order's, one order has one session, a second payment is `paid_twice` with its refund task, and anything the office changes on the order closes the session first.

**The site's page.** `/pay/<token>`: noindex, a token page (the token is a bearer: never logged, never in an address an analytics tool reads, never in `localStorage`). The token is 32 url-safe characters (`^[A-Za-z0-9_-]{32}# Storefront: the website and labs' links on Stripe, with admin as the backend

Design, 2026-12-16. Brought up to the code on 2026-12-21, after the whole-branch review (the contracts review's M9): where this document and the code differed, the code was right and the document changed. Status: built, reviewed and joined on one `storefront` branch in each of three repos, and run on one Mac. **Nothing here is live.** Going live is the owner's, step by step, by `docs/go-live-checklist.md`. Shopify stays on until then, and each switch, left unset, is the rollback.

## Intent

The website (`squarage.com`) takes every product, photo, cart and checkout from Shopify, and labs makes a Shopify draft order for every custom link. The owner is leaving Shopify for Stripe. This project makes admin the backend for both: a product feed the website reads, one checkout at `squarage.com/checkout` that carts and custom links both pay through, shipping priced by carrier, orders in admin with tracking, and customer emails.

**Goals.** A full test version on one Mac: products and photos from admin; a cart; a checkout page in the site's own design; live shipping prices; tax; a paid order in admin; a confirmation email; an order page for the customer; a custom link paid the same way; a label bought in admin and a shipped email.

**Not goals (first test version).** Going live. The express wallet button. Bank debit on website carts. Text notifications. Moving admin's own payment links off `/pay`. (Discount codes stood in this list as "required before go-live". They are built: "Discount codes" below.)

**It would be a failure if** a customer could pay without a shipping charge, a price could come from the browser, an order could exist that was never paid, a secret or a client secret reached a log, or the site with its switch off behaved any differently from today.

## Decided by the owner

- Checkout is `/checkout` on squarage.com, in the site's design; only the payment fields are Stripe's.
- Shipping prices from Shippo, from a box size and weight per product; a product can be freight with one flat price.
- Labels are bought in admin; tracking fills in; the shipped email goes out.
- Customers only ever see squarage.com. A custom link's Pay Now uses the same checkout.
- Admin gets an Emails tab showing the templates, headed by the Squarage wordmark with "Studio".
- Purchase tracking for Meta and Google: wanted if it can be built. (Built: "Purchase events" below.)

## Approaches considered

1. **Stripe's hosted or embedded Checkout for the website too** (what admin's `/pay` uses). Least code, but the page is Stripe's, the address step is Stripe's, and carrier rates would need Stripe's own shipping hooks. Rejected: the owner wants the site's own page.
2. **Payment Intents with our own tax and totals.** Full control, but we would own tax calculation, totals and every payment state. Rejected: more to get wrong on a money path.
3. **Checkout Sessions in `ui_mode: 'elements'` with server-only shipping (chosen).** Stripe keeps the session, the totals and the tax; our page draws everything; only our server can set the address and the offers. The spike proved it on the sandbox.

## The shape

```
browser ─> squarage.com                       admin                                   outside
           product pages  ── site server ──>  GET  /api/store/catalog
           cart (in the browser)
           /checkout      ── site server ──>  POST /api/store/checkout                 ─> Stripe (session)
             address      ── site server ──>  POST /api/store/checkout/<id>/shipping   ─> Shippo, Stripe (update)
             pay (Stripe's fields) ──────────────────────────────────────────────────> Stripe
           /checkout/done, /order/<token> ──> GET  /api/store/order/<statusToken>
                                              POST /api/stripe/webhook  <──────────── Stripe
                                                makes the order, queues the email    ─> Resend
labs: makes a link with no Shopify; reads `orders` to see which option was paid
```

The browser never talks to admin. The site's server does, with `Authorization: Bearer <secret>` (admin: `STORE_API_SECRET`; the site: `ADMIN_STORE_URL`, `ADMIN_STORE_SECRET`, server only) and the customer's address in `X-Store-Client-IP`, which admin trusts only with the right secret and uses only for rate limits. Admin also needs `STORE_SITE_URL` (the site's origin, for `return_url` and for links in emails).

## Part 1. The product feed

`GET /api/store/catalog`. 200 with the JSON below; 401 without the right secret; 503 `{ "problem": "retry" }`. One call returns everything. Admin may cache 60 seconds. Only products with "On the website" on; a variant not for sale is present with `availableForSale: false`.

```ts
type Feed = {
  version: 1
  generatedAt: string
  collections: Array<{ handle: string; title: string; productHandles: string[] }>   // display order
  products: FeedProduct[]
}
type FeedProduct = {
  id: string; handle: string; title: string; description: string; productType: string; tags: string[]
  createdAt: string; updatedAt: string
  availableForSale: boolean                       // true when any variant is
  collections: Array<{ handle: string; title: string }>
  sizeText: string
  options: Array<{ id: string; name: string; values: string[] }>   // 0 to 2
  variants: Array<{
    id: string; title: string                     // values joined ' / '; 'Default Title' with no options
    availableForSale: boolean; priceCents: number
    selectedOptions: Array<{ name: string; value: string }>
    imageId: string | null
  }>
  images: Array<{
    id: string; src: string                       // absolute, loads with no sign-in, stable per photo
    alt: string; width: number; height: number
    role: 'photo' | 'dimensions'
    variantId: string | null
    optionValues: string[]                        // option values this photo shows
  }>
}
```

Rules (from the first build and its review):

1. A product with no options: `options: []`, one variant titled `Default Title` with `selectedOptions: []`.
2. `src` paths are opaque: built from the photo's id, never from a file name.
3. Saving a photo whose Alt names an option value not among its `optionValues` shows a warning.
4. Within one product, no option value may be contained in another; admin refuses it on save.
5. The site reads the photo host at build time (`ADMIN_PHOTO_ORIGIN`, else `ADMIN_STORE_URL`).
6. The site's adapter writes the legacy `altText` as the word `dimensions` (when `role` is `dimensions`), each of `optionValues`, then `alt`, each trimmed, joined by single spaces.
7. One switch on the site: `NEXT_PUBLIC_CATALOG_SOURCE`, `shopify` (default) or `admin`.
8. When admin cannot answer, the site serves the last good feed, caches the failure 30 seconds, and never lets an empty or malformed feed replace a good one. Prices are read again by admin at checkout, so a stale shop is safe to browse.

While the photo store is suspended, `src` is admin's own copy of the photo (the repo backup), served without sign-in for this purpose only.

## Part 2. Checkout

### Principles

- **A cart is a `checkouts` row, not an order.** It mints the order's id up front. The order is inserted by the webhook, from the row's frozen lines, when Stripe says paid.
- **Prices never come from the browser.** The site sends variant ids and quantities. Admin prices them and freezes the lines.
- **Money shown on the page comes from Stripe's session** (`session.total`), never from our own sums. Tax is never computed or assumed by us.
- **The address and the offers always go to Stripe in one update.** Never an address alone: the spike paid a session that had an address and no shipping option, with no shipping charged.
- **The client secret is a bearer.** It goes only to the cart's own browser through the site's server, never into a log, an address or an error.

### The calls

```
POST /api/store/checkout
  { checkoutId?: string,
    source: { kind: 'cart', lines: Array<{ variantId: string, quantity: number,
                                           unitCents?: number }> }   // a hint only, see below
          | { kind: 'link', token: string, option: number },         // option: the option's NUMBER in labs
    delivery: 'ship' | 'pickup',
    contact?: { name?: string, email?: string, phone?: string } }
  → 200 { checkoutId, statusToken, clientSecret,
          publishableKey,                 // admin's, so the site's key can never disagree with admin's mode
          expiresAt, delivery,
          lines: Array<{ variantId|null, title, variantTitle, quantity, unitCents, lineCents, imageSrc|null }>,
          subtotalCents,
          changes: Array<{ variantId: string | null, reason: 'gone' | 'price' | 'quantity' }>,
          shipping: { mode: 'calculated' | 'fixed' | 'free' | 'pickup', amountCents?: number },
          shipTo: ShipTo | null,          // what was stored earlier, so a reload can show it
          contact: { name: string | null, phone: string | null },   // the row's own; never the email
          options: Offer[], selectedId: string | null }
  → 401 { problem: 'unauthorized' }            // the bearer secret
  → 404 { problem: 'not_found' }               // a link only: see below
  → 409 { problem: 'closed', statusToken? }    // already paid: show the order
  → 422 { problem: 'empty' | 'invalid' }       // nothing left to buy, or a bad body
  → 429 | 503 { problem: 'retry' }
```

- **`unitCents` in the request is a hint, never a price.** It is the price the site showed. Admin prices every line from the catalog and uses the hint only to say "the price changed" (`changes[].reason: 'price'`). A request without it is priced the same.
- **A link that cannot be paid is 404 `not_found`,** one body for all of: an unknown token, a revoked link or option, an option that does not exist, a currency other than USD, a price that cannot be read. It also ends that link's open checkouts.
- **`changes[].variantId` is `null` for a link:** a link has no variant. A link's only change is `{ variantId: null, reason: 'price' }`, when its price moved since the checkout was made.
- **`contact` is the name and phone the checkout's row holds** once this call's write is in, on every 200, for a cart and a link. A reloaded page fills an empty Full name and phone from it: a delivery's name also comes back in `shipTo`, a pickup has no `shipTo`. A new link checkout's name is the link's customer unless the request typed one. It never carries the email.
- **`closed`'s `statusToken`** is sent only to a request whose `checkoutId` is the checkout that was paid. A caller holding only a link's token gets `closed` with none. A link whose order was cancelled stays `closed`: it cannot be paid again, and a new link is made.
- **No code and no discount amount in any call.** A cart's session is made with `allow_promotion_codes`, a link's never; the customer's code goes from the page to Stripe.js alone ("Discount codes" below).

- No `checkoutId`, or one that is unknown or expired: a new checkout and a new Stripe session.
- An open `checkoutId`: the same checkout. Changed lines update the session's `line_items` (and, when an address is stored, the offers again, in the same Stripe update). A changed `delivery` expires the session and makes a new one of the other shape (a pickup-shaped session cannot become a delivery), so `clientSecret` may differ from the last answer. `contact` is stored on the row.
- `lines` in the answer are what admin froze: a variant that is gone or not for sale is dropped and named in `changes`; a price that differs from what the site showed is named too (the site shows "the price changed").
- A checkout lives 4 hours (`expires_at` on the session and the row). The cart outlives it in the browser.

```
POST /api/store/checkout/<checkoutId>/shipping
  { name: string, phone?: string,
    address: { line1, line2?, city, state, postal_code, country: 'US' } }
  → 200 { options: Offer[], selectedId,
          totals: { subtotalCents, discountCents, shippingCents, taxCents, totalCents } }
          // discountCents is Stripe's own figure (0 with no code); subtotalCents is before it, totalCents after it
  → 200 { options: [], problem: 'no_rates', clientSecret? }
  → 422 { problem: 'address', fields: string[] }
  → 409 { problem: 'expired' | 'closed' | 'pickup' }
  → 429 | 503 { problem: 'retry' }

type Offer = { id: string,                       // Stripe's shipping rate id for THIS answer
               kind: 'local_delivery' | 'carrier' | 'freight' | 'fixed' | 'free',
               label: string, amountCents: number, minDays?: number, maxDays?: number }
```

- One Stripe update carries the address and up to five offers. The first offer is the one Stripe selects, so the order is: local delivery when the address qualifies, then the others by price. Every update makes new rate ids and re-selects the first; ids from an earlier answer are refused by Stripe.
- Admin stores the address, the offers with their Stripe ids, and what that update answered (`amount_total`, tax, shipping) in `checkouts.offers`.
- **No rates** (Shippo cannot price it, or it failed): no payment may be possible. If the session never had an address it is left alone (it cannot be confirmed). If it had one, admin expires that session and makes a new one, and the answer carries the new `clientSecret`. The page says: "We couldn't price shipping to this address. Contact us."
- Rate limit per checkout and per address: every call is a Shippo call too ("Rate limits" below).

```
GET /api/store/order/<statusToken>
  request header, optional:  X-Store-Order-Version: 2     // the receipt page sends it; only then can an order be 'unpaid'
  → { state: 'open' }                             // not paid; back to checkout
  → { state: 'confirming' }                       // Stripe says paid, the order is not made yet
  → { state: 'expired' }
  → { state: 'paid' | 'shipped' | 'delivered' | 'refunded' | 'cancelled' | 'unpaid', number,
      placedDay, payment, steps,                  // the receipt and the tracker: the section below
      lines, subtotalCents, discountCents, shippingCents, taxCents, totalCents,
      delivery: 'shipping' | 'local_delivery' | 'pickup', shipTo: { city, state } | null,
      shipments: Array<{ carrier, trackingNumber, trackingUrl, status }> }
  → 404 { problem: 'not_found' }
```

`state: 'unpaid'` is answered only with the header exactly `2`; without it such an order is the 404. `discountCents` is what a code took off (0 with none), and `totalCents` is after it. The page is the receipt for every order, an office order (cash, a transfer, a payment link) too. All of it is in the section below.

The return address says nothing: a paid and an unpaid return from Klarna arrive identically. The done page asks this call. While the row is open and unpaid in the database, admin asks Stripe for the session's status (cached a few seconds per checkout) to tell `open` from `confirming`. Only the webhook makes the order.

#### The order answer since the orders redesign (2026-12-17): the receipt and the tracker

The website's `/order/<token>` page is the customer's receipt, for every order: a website order, and one made in the office (cash, a bank transfer, a payment link). Every order now has a `statusToken`. The call, its bearer secret, its rate limits, `X-Store-Client-IP`, the JSON 404 and the three checkout states (`open`, `confirming`, `expired`) are unchanged. The order answer changes in three ways. All of it is additive: a caller that reads only the old keys keeps working.

**1. Three new keys on every order answer** (sent to every caller, whatever header it sends):

```ts
placedDay: string                    // 'YYYY-MM-DD', the day the order was placed, in the studio's time
payment: {
  status: 'paid' | 'unpaid' | 'refunded',   // 'refunded' only when everything Stripe took was given back
  day: string | null,                // 'YYYY-MM-DD' it was paid, in the studio's time; null when not paid
  how: 'cash' | 'transfer' | 'online' | null,   // 'online' is a card or a wallet through the website or a payment link;
                                     // null when not paid, or when an old order does not say
  refundedCents: number              // 0 when nothing was refunded; a part refund leaves status 'paid'
}
steps: Array<{
  key: 'placed' | 'in_production' | 'built' | 'shipped' | 'ready_for_pickup' | 'delivered' | 'picked_up',
  label: string,                     // ready to show: 'Order placed', 'In production', 'Built', 'Shipped',
                                     // 'Ready for pickup', 'Delivered', 'Picked up'
  reached: boolean,
  day: string | null                 // 'YYYY-MM-DD' the step was reached; null when not reached, or reached on a day that was not recorded
}>
```

- `steps` is the whole row to draw, in order, for this order's `delivery`: `shipping` has placed, in_production, built, shipped, delivered; `pickup` has placed, in_production, built, ready_for_pickup, picked_up; `local_delivery` has four: placed, in_production, built, delivered. Every step up to the one the order is at has `reached: true`; the current step is the last one reached. Draw the labels as sent; do not derive the row from `delivery`.
- `steps` is `[]` for an order that is cancelled or refunded in full: draw no tracker, the `state` says why.
- `payment.how` never names a company. Suggested words: "Paid Dec 5, 2026 in cash", "by bank transfer", "online"; with `how: null`, "Paid Dec 5, 2026". A part refund: "Refunded $X" under it.
- A step never promises a date. There is no estimated day in the answer.

**2. `state` is read from the order's step**, not from its shipments, and stays one of the same words: `refunded` (first, as before), `cancelled`, `delivered` (the step is delivered or picked_up), `shipped` (the step is shipped), else `paid`. A pickup that is ready for pickup is `paid`: nothing has shipped, and `steps` says the rest. `shipments` is unchanged (live shipments only) and still carries the tracking.

- A label bought, tracking added, or a delivery marked done moves the step in the same write, so `state` and `shipments` still change together. The office can also set a step by hand: an order may be `shipped` or `delivered` with `shipments: []`, and the page must draw that without tracking.
- An order whose step was never stored (one from before the redesign that the one-time backfill has not reached) is answered by the old rule, from its shipments. The website cannot tell and need not.
- A Stripe payment on an order that was paid another way (cash, a transfer) is not the order's: it is never `totalCents`, never `payment.refundedCents`, and its refund never makes the order `refunded`. For every order Stripe was paid for, nothing changes.

**3. An order that is not paid is answered only to a caller that asks for it.** The request header is:

```
X-Store-Order-Version: 2
```

- With the header exactly `2`: an order that is not paid (and not cancelled) is answered like any other, with `state: 'unpaid'`, `payment.status: 'unpaid'`, `payment.day: null`, `payment.how: null`, and `totalCents` the total due (lines + shipping + tax - discount). `'unpaid'` is the sixth word of `state` and only such an order has it. Its `steps` are sent like any order's (the office may move an order before it is paid).
- Without the header, or with any other value: such an order is the JSON 404 `not_found`, as today, so a page built before this never shows an unpaid order as paid.
- A cancelled order that was never paid is answered to every caller, as before, with `state: 'cancelled'` and `payment.status: 'unpaid'`.
- Everything else is the same with or without the header.

The rest of the answer is as it was: `number` (a plain number; the website writes it as it likes, admin and the emails write `#0102`, at least four digits), `lines` (each `{ title, variantTitle, quantity, unitCents, lineCents, imageSrc }`; an order made in the office has lines with `variantTitle: ''` (an empty string, never null) and `imageSrc: null`), `subtotalCents`, `discountCents`, `shippingCents`, `taxCents`, `totalCents` (what Stripe took when Stripe paid it, else lines + shipping + tax - discount), `delivery`, `shipTo: { city, state } | null`, `shipments`. **Never** the name, the email, the phone, the street, the ZIP, a payment id or any id but the order's number.

A receipt therefore has: the number and `placedDay`; the lines with their pictures; the four amounts and the total; `payment` (whether, when and how); where it goes (`delivery`, `shipTo`); the tracker (`steps`) and the tracking (`shipments`).

The office can email this page's link to the customer (the receipt email, and the emails about a step), so the page may be opened long after the order was placed, by an order that never went through the website's checkout. The receipt email can be sent again; the office's Emails tab shows the last time a receipt was sent, not each send.

**Ship gate (decided 2026-12-17).** Admin's orders redesign goes to production only together with the website's page that sends the header: until the website asks with `X-Store-Order-Version: 2`, the link the office gives for an unpaid order opens the website's not-found page.

). No cart, no Deliver / Pick up choice, no discount box, no option.

#### The three calls

All three carry the store's bearer secret and `X-Store-Client-IP`, as today.

```
POST /api/store/checkout
  { source: { kind: 'order', token: string } }       // nothing else is read: no checkoutId, delivery or contact
  → 200 { statusToken,                 // the ORDER's own: the done page and /order/<statusToken> use this one token
          clientSecret, publishableKey,
          expiresAt,                   // ISO time; the session lasts 23 hours, and a start within its last 30 minutes makes a new one
          number,                      // the order's number, a plain number (the site writes #0102)
          delivery: 'ship' | 'pickup', // the order's own: 'ship' for Shipping and Local delivery
          lines: Array<{ variantId: null, title, variantTitle: '', quantity, unitCents, lineCents, imageSrc: null }>,
          subtotalCents,               // the lines only
          taxCents: number | null,     // see "Tax" below
          shipping: { mode: 'fixed', amountCents, label: 'Shipping' | 'Local delivery' }   // amountCents may be 0
                  | { mode: 'pickup' },
          changes: [], shipTo: null, contact: { name: null, phone: null }, options: [], selectedId: null }
  → 401 { problem: 'unauthorized' }
  → 404 { problem: 'not_found' }                     // this link pays nothing: see below
  → 409 { problem: 'closed', statusToken }           // paid (or paid and refunded): send the customer to /order/<statusToken>
  → 409 { problem: 'confirming', statusToken }       // a payment is being confirmed: send the customer to the done page
  → 422 { problem: 'invalid' }                       // the body
  → 429 | 503 { problem: 'retry' }
```

- **There is no `checkoutId`.** The token is the only key. A reload calls start again and gets the same session's `clientSecret` while that session is open, was made for the order as it is now, and has more than 30 minutes left. Two tabs hold the same session.
- **`shipTo`, `contact`, `options` and `selectedId` are always empty in this answer,** also after an address was sent. Admin reads no name and no address of an order for this page, and gives none back: a link can be forwarded. After a reload the customer types the address again and the same session is updated.
- **404 `not_found`, one body,** for: a token of the wrong shape, an unknown token, a link the office turned off or replaced (New link), a cancelled order, and an order no link can pay (no line, a total under 50 cents or too large, more than 100 lines, an order that holds a discount, an order Stripe holds a stray payment for). The page says the link cannot be paid and nothing else.
- **409 `closed`** always carries the order's `statusToken` (unlike a link's `closed`): the order is paid. A refunded order is `closed` too; the receipt says which.
- **409 `confirming`**: Stripe says the order's session is complete and the event has not landed, or a bank payment is clearing (days). The status call answers `confirming` for that token until it is paid.
- **503 `retry`** also when payments are off in admin (no Stripe key, or the publishable key missing or of the other mode), when `STORE_SITE_URL` is not set, when the order has no status token, and for a pickup with the tax switch on while admin has no pickup tax location. 429 `retry` for the limits (below).
- **An expired link:** a pay link has no end date of its own. The office ends it by turning it off or making a new one (404). Only the session expires, and start makes the next one.

```
POST /api/store/checkout/order/shipping
  { token: string, name: string, phone?: string,
    address: { line1, line2?, city, state, postal_code, country: 'US' } }
  → 200 { options: [ { id, kind: 'fixed' | 'local_delivery', label: 'Shipping' | 'Local delivery', amountCents } ],
          selectedId,                  // that one option's id
          totals: { subtotalCents, discountCents: 0, shippingCents, taxCents, totalCents } }
  → 401 { problem: 'unauthorized' }
  → 404 { problem: 'not_found' }                     // as start
  → 409 { problem: 'expired' }                       // no open session for the order as it is now: call start again
  → 409 { problem: 'closed' | 'confirming', statusToken }   // as start
  → 409 { problem: 'pickup' }                        // the order is a pickup: it takes no address
  → 422 { problem: 'address', fields: string[] }     // the same checks and field names as a checkout's shipping call
  → 422 { problem: 'invalid' }
  → 429 | 503 { problem: 'retry' }
```

- **An order that is delivered always needs this call before it can be paid**, with the tax switch on or off: the session is made with no address and no delivery option, and only this server can set them (`permissions.update_shipping_details: 'server_only'`), so the card fields cannot confirm until it has answered 200. It is what Stripe's own form on `/pay` asks for today, and with the tax switch on it is the address Stripe Tax taxes by. `shipping.mode` in the start answer says which shape the page is: `fixed` asks for the name and address, `pickup` asks for nothing and never calls this.
- **Exactly one option, never `no_rates`.** The amount is the order's typed delivery amount (it may be 0), never priced by a carrier. `kind` is `local_delivery` for a local delivery and `fixed` for a shipment. One Stripe update carries the address and the option together; `id` is Stripe's rate id for this answer and changes with each call.
- `phone` is accepted and not kept. The name and address go to the Stripe session and nowhere else before payment. When the payment lands, the address fills the order's own only where the office typed none (as `/pay`).
- `totals` are Stripe's own numbers for the session, with the typed tax moved to its own figure (see "Tax").

```
GET /api/store/order/<statusToken>        // unchanged, with one addition for a caller that does not send version 2
```

- **Addition:** an order that is not paid and not cancelled was the 404 for such a caller. It still is, unless the order holds a Stripe session or a clearing bank payment. Then: `{ state: 'confirming' }` while Stripe says the session is complete or a bank payment is clearing; `{ state: 'open' }` while the session is open. So the done page reads an office order's payment exactly as it reads a checkout's: `open`, `confirming`, then the order (`paid`).
- A caller that sends `X-Store-Order-Version: 2` is answered as before: `unpaid` until the payment is recorded (the receipt page shows "Not paid yet." for a clearing bank payment too).

#### What the session is

- **The return address** is `<STORE_SITE_URL>/checkout/done?t=<statusToken>&kind=order`. `kind=order` is a plain word so the done page can tell an office order's return without keeping a mark: it never empties a cart for it. `t` is the order's status token, the same one `/order/<token>` takes. No address of admin is in it.
- **The lines** are the order's lines as typed (title, quantity, price each). The delivery charge is the order's typed amount. A pickup is one $0 "Pickup" option and no address, taxed at the studio's tax location.
- **Tax.** `taxCents: null` means the Stripe Tax switch is on: Stripe works the tax out from the address (or the studio's location for a pickup), the page reads it from Stripe as a link's page does, and the order's typed tax is not charged. A number means the switch is off: that typed amount is charged as a line of the session named "Sales tax" (only when above 0), so **Stripe's own subtotal is `subtotalCents + taxCents`**. Show it as the Tax row. The rule the page pays by is then: the card form's total = `subtotalCents + taxCents` + the delivery option drawn. `totals.taxCents` in the shipping answer is that same typed amount, and `totals.subtotalCents` the lines only, so both answers agree.
- **The delivery charge's tax code** is the taxed one (`txcd_92010000`): the office typed the amount, so it is never known to be a carrier's cost (`deliveryTaxCode`).
- **No discount code:** the session is made without `allow_promotion_codes`. An order that holds a discount has no pay link at all.
- **Bank debit is offered when the Stripe account offers it**, as on `/pay` today: `/pay` sends no list of payment methods and excludes none, so the account's settings decide (cards, wallets, Link, and US bank account when it is switched on there). The website's cart and link sessions exclude `us_bank_account`; this one does not. A bank payment completes as not yet paid: the done page reads `confirming`, the order says "Payment clearing" in the office, and it is paid (or fails, with a task) days later. **Not proven in the site's card form.** If the site should not offer it, it is one constant in admin.
- **Metadata:** `order_id` only (and the request's fingerprint). Never `checkout_id`: that key is what sends a session's events down the website checkout's path, and this one must take `/pay`'s.
- **Purchase.** The site's server-side Purchase route asks the status call and will read this order as `paid` once it is. Whether a typed order paid by link is a Purchase for Meta and GA is the site's call; admin sends no event.

#### What differs from a link's checkout

| | A custom link (`kind: 'link'`) | An office order (`kind: 'order'`) |
|---|---|---|
| Key | `checkoutId` after the first start | the pay token, every call |
| Kept in admin | a `checkouts` row, frozen lines, the address and offers | nothing new: the session id on the order, as `/pay` |
| The order | made by the webhook when paid | exists already; the same id is paid |
| Shipping call | `/api/store/checkout/<checkoutId>/shipping` | `/api/store/checkout/order/shipping`, token in the body |
| Options | priced, fixed or free; up to five | one, the typed amount; or a pickup |
| Reload | `shipTo` and `options` come back | always empty; the address is typed again |
| `closed` | `statusToken` only to the paying checkout | always with `statusToken` |
| New refusal | | 409 `confirming` |
| Status token | minted for the checkout | the order's own, also its receipt's |
| Bank debit | never | when the account offers it |
| Tax field | none (Stripe's totals) | `taxCents` |
| Session life | 4 hours | 23 hours |

#### Admin's own `/pay/<token>`

- `PAY_LINK_BASE` unset: everything is as it was. The link is admin's `/pay/<token>`, the page shows Stripe's embedded form, the return address is admin's.
- `PAY_LINK_BASE` set to an origin (the site's): "Copy payment link" gives `<PAY_LINK_BASE>/pay/<token>` (it already did), and admin's own `/pay/<token>` answers with a redirect (307) to that address, for every token, known or not, with nothing of the query kept. Its form route makes no session. One exception, so a site that still forwards `/pay/*` to admin cannot loop: a request that arrived through the base's own host is served as before.
- **Set `PAY_LINK_BASE` only once the site's `/pay/<token>` page is live.** A session of the old shape still open at that moment is closed and replaced by the first start call (its fingerprint is not the new shape's), so an order never has two.

#### Rate limits

Start: 30 a minute per customer address and 20 a minute per token (the link's limits), and 20 new sessions an hour per token (`/pay`'s own; handing the open session back again does not count). Shipping: 12 a minute per token and 30 per customer address. Wrong secrets: 30 a minute per caller. All in memory, per server instance, as the others.

### Purchase events (as built)

- **Meta's Purchase is sent by the site's server.** The done page posts once per order to the site's own `POST /api/checkout/purchase`. That route asks admin's status call and sends Meta's Conversions API `Purchase`, with the value from admin's answer, never from the browser. No browser pixel event is sent for a Purchase, and the Meta browser pixel is off on every checkout and order page in admin mode.
- **Google's `purchase` is sent by the browser,** from the done page, from the status answer the page holds.
- An order whose `payment.status` is `unpaid` is never a Purchase. The receipt page (`/order/<token>`) sends none.
- Admin sends no analytics event. It only answers the status call.

### Rate limits (as built)

Admin's own limits are counters in memory, per server instance, each a number a minute:

| Route | Limit |
|---|---|
| start call | 30 per customer address (`X-Store-Client-IP`, else the caller); 20 per link token |
| shipping call | 12 per checkout and 30 per customer address |
| order status | 120 per customer address |
| catalog feed | 120 per caller, right secret or wrong (it has no counter of its own for wrong secrets) |
| photo | 1200 per caller |
| the checkout and order routes (start, shipping, order status) | 30 wrong secrets per caller |

They hold one instance to a number, not the whole deployment. **The limit that holds the whole deployment is a firewall rule, not a database counter** (the plan's counter was dropped). The rules, as the go-live checklist sets them (4A step 12):

- **On the site's project, for the checkout:** `/api/checkout`, its shipping route, its status route and its purchase route. The site sees each visitor's own address.
- **On admin's project, only what browsers call:** `/pay/*`, the subscribe endpoint, sign-in, and `/api/store/photo/*`.
- **None on admin's `/api/store/checkout*`, `/api/store/order/*`, `/api/store/catalog` or the webhook.** Those routes see one caller, the site's server. A rule by IP would count every customer as one.

### Discount codes (built 2026-12-19 to 21)

A customer types a code on the website's checkout, and Stripe applies it. Admin's part is to make each subscriber's code and to record what Stripe took off.

- **Where a code comes from.** The website's popup posts a sign-up to admin's subscribe endpoint (the browser calls it, so its CORS list, `ALLOWED_ORIGINS`, names the website's origins; unset, the defaults include `https://www.squarage.com`). Admin makes a welcome code, `WELCOME10-` and six characters, and mails it. With `DISCOUNT_CODES` unset the code is a Shopify code, as before. With `DISCOUNT_CODES=stripe` it is a Stripe promotion code under one coupon (`STRIPE_WELCOME_COUPON`), and its id is kept on the subscriber's row.
- **The welcome email's link.** A Stripe code: `https://www.squarage.com/products#discount=<code>`. The code rides after a `#`, which never reaches a server, a Referer or a log. The site takes it off the address before any analytics tool exists and only fills the checkout's code box with it. A Shopify code keeps the query form, `https://www.squarage.com/products?discount=<code>`, which the site reads the same way.
- **The codes already mailed.** `scripts/import-welcome-codes.ts` makes a Stripe code for each subscriber whose mailed welcome code still has days left (30 from the sign-up) and who holds no Stripe code yet. The Stripe code has the same text and ends when the mailed one does. It is run once, at the site's switch: a dry run first, then the apply on the owner's word. A second run makes nothing twice.
- **At the checkout.** The typed code goes to Stripe.js alone (`applyPromotionCode`). **No call of admin carries a code or a discount amount.** Every amount shown is Stripe's. A cart's session allows a code; a link's never does.
- **The paid check.** `amount_total` less tax must equal the frozen subtotal, less Stripe's discount, plus the stored offer. The discount is from 0 to the subtotal. Any discount on a link's session raises the amount task.
- **What is stored.** `orders.discount_cents` and `orders.discount_code`, from Stripe's event. The office's totals, the receipt, the emails and the order answer (`discountCents`) are all after the discount.
- **One use.** Stripe counts a use when Pay is pressed, paid or not, so a code carries no use limit of Stripe's. Admin switches its own code off once the order's payment is recorded.
- **Never logged:** a code, a promotion code's id beside an email, a coupon id. A promotion code's only metadata is the subscriber row's id, never the email.

### The Stripe session

Delivery:

```js
{ mode: 'payment', ui_mode: 'elements',
  line_items: [{ price_data: { currency: 'usd', unit_amount, tax_behavior: 'exclusive',
                   product_data: { name, tax_code: 'txcd_99999999' } }, quantity }],
  automatic_tax: { enabled: true },
  shipping_address_collection: { allowed_countries: ['US'] },     // required for server_only
  permissions: { update_shipping_details: 'server_only' },
  excluded_payment_method_types: ['us_bank_account'],
  wallet_options: { link: { display: 'never' } },                  // see "Open for the owner"
  allow_promotion_codes: true,                                     // a cart only; never on a link's session
  return_url: '<STORE_SITE_URL>/checkout/done?t=<statusToken>',
  client_reference_id: <orderId>,
  metadata: { order_id: <orderId>, checkout_id: <checkoutId> },
  payment_intent_data: { metadata: { order_id: <orderId>, checkout_id: <checkoutId> } },
  expires_at }
```

No `shipping_options` at creation: the session cannot be confirmed until the shipping update. Never `payment_method_types`. Never `payment_intent_data.receipt_email` (Stripe's own receipt stays off; the customer gets one email, ours).

The shipping update: `collected_information.shipping_details { name, address }` and `shipping_options: [{ shipping_rate_data: { type: 'fixed_amount', display_name, fixed_amount, tax_behavior: 'exclusive', tax_code: 'txcd_92010000', delivery_estimate? } }]`, together.

Pickup: no `shipping_address_collection`, no `permissions`; each line's `product_data.tax_details: { tax_code, performance_location: <the studio's tax location> }`; one `shipping_options` entry "Pickup" at 0. Tax appears only once the card's ZIP is typed.

Admin's existing session reuse, fingerprint and expire-then-store rules (`src/payments/`) apply to these sessions as they do to `/pay`'s. A second request builder sits beside `sessionRequest`; only `src/payments/stripe.ts` imports the server `stripe` package.

### The webhook

`checkout.session.completed` (and `async_payment_succeeded`) whose metadata names a checkout, `payment_status: 'paid'`: one batch, each statement "if absent", safe when Stripe sends twice:

- the project and the order (id = the checkout's `order_id`; `source` `stripe` for a cart, `custom_link` for a link; `status_token`, `checkout_id`, `share_token`, `share_option`; delivery, `ship_to`, `shipping_service` from the matched offer; `shipping_cents`, `tax_cents`, what Stripe took; the email from `customer_details.email`; the name from the shipping name, else the contact's);
- the order's lines from the frozen lines, and their build tasks by the existing rule;
- the checkout marked completed;
- an `order_emails` row, kind `confirmation`, queued;
- the `stripe_events` row.

Checks, each raising a task for the owner while still recording the money: a delivery whose `shipping_cost` is null or whose rate id and amount are not among the stored offers; `amount_total` or tax differing from the last update's stored answer; a link whose row changed since the checkout was made (fingerprint). Refunds and disputes that arrive before the order exists look at `checkouts` by payment intent.

The email is sent after the batch, never inside it; a failure stays `failed` on its row and shows in the Emails tab with Send again.

### The page (`squarage.com/checkout`), rules from the spike

1. Stripe.js from `js.stripe.com` (never bundled); `Stripe(publishableKey, { developerTools: { assistant: { enabled: false } } })`.
2. `stripe.initCheckoutElementsSdk({ clientSecret, elementsOptions: { appearance, fonts }, defaultValues: { email? } })`, **one object per client secret**, kept outside the render (strict mode runs effects twice; two objects do not share state). One Payment Element per object: `getPaymentElement() ?? createPaymentElement(...)`; cleanup unmounts.
3. Never `defaultValues.shippingAddress`: it breaks a server-only checkout. The page keeps the typed address in its own fields.
4. **Every call that makes admin update the session runs inside `actions.runServerUpdate(...)`**; a server change made outside it leaves the page stale and Pay is refused once.
5. **After a reload** the SDK has no address and no email: one `runServerUpdate` (re-posting the stored address) before Pay can show, and the email from the page's own copy.
6. Email: `actions.updateEmail`. Option picked: `actions.updateShippingOption(id)`. After any address change the delivery choice is shown again (the first is re-selected).
7. Pay is enabled only while `session.canConfirm` and, for a delivery, `session.shipping` is not null. `confirm()` both throws (missing email or address: our fault) and answers `{ type: 'error' }` (a decline, an updated order, an inactive session): handle both.
8. Expiry is silent to an open page. "No longer active" from Pay or `runServerUpdate`: ask the site's server, start again or show the order.
9. A custom font's file must be at an `https://` address served with CORS; on `http://localhost` it falls back.
10. CSP: `script-src` and `frame-src` `https://js.stripe.com https://*.js.stripe.com`, `frame-src https://hooks.stripe.com`, `connect-src https://api.stripe.com`; `Permissions-Policy` must allow `payment`.

## Shipping

- **Per product** (`catalog_products.shipping`, optional override on a variant): either parcels, `{ kind: 'parcel', boxes: [{ lengthIn, widthIn, heightIn, weightLb }] }`, or freight, `{ kind: 'freight', priceCents }`. A product with neither cannot be priced: checkout answers `no_rates` for a cart holding it.
- **Carrier rates** from Shippo for the cart's boxes, ship-from in Settings; Shippo's price passed through plus a handling amount from Settings (starts at 0). `src/shipping/` holds the one file that talks to Shippo, guarded to a test key outside production as Stripe's is, with a fake for tests.
- **Freight:** if any line is freight, the carrier offers are replaced by one "Freight" offer.
- **Local delivery:** a table of ZIP codes with their centres; straight-line distance from the studio's ZIP. Within the radius in Settings, "Local delivery" is offered at the fee in Settings.
- **Custom links:** the link's own rule: calculated ("Ships like" a product: that product's boxes), fixed, or free.
- **Shipping an order (admin):** buy the label from the order page, print it, tracking and carrier stored in `shipments`, the order shows Shipped, the shipped email is queued. A tracking number can also be pasted by hand.

## Emails

Order confirmation and shipped, sent through Resend with an idempotency key, logged in `order_emails`. Both link to `squarage.com/order/<statusToken>`. The Emails tab renders each template with a sample order, has "Send me a test", and lists sent mail. The header is the Squarage wordmark with "Studio", drawn once as a picture (mail programs do not load the site's fonts). Outside production, mail goes only to one allowed address (`MAIL_ALLOWED_TO`, read by `src/mail/guard.ts`); with none set, nothing is sent.

## Labs

Behind a switch (`LINKS_CHECKOUT`, `shopify` default or `site`): no draft orders on make, re-price or revoke; a link's Pay Now goes to `squarage.com/checkout?link=<token>&option=<n>`; paid status is read from `orders` by `share_token` and `share_option`; paying one option closes the others. A link's checkout is made when the customer clicks, never when the link is made. Labs keeps Mark paid and re-pricing; a link changed while someone is paying still records the money and raises a task.

## Database: migrations `0005`, `0006` and `0007` (additive only)

Three migrations carry this project. The table below is `0005` (the storefront). The two after it:

- **`0006_order_steps.sql`** (the orders redesign): two nullable columns on `orders`, `step` (placed, in_production, built, shipped, ready_for_pickup, delivered, picked_up; null reads as placed) and `step_days` (jsonb, the day each step was reached). The order answer's `steps` reads them. A one-time backfill (`scripts/backfill-order-steps.ts`) gives a step, and a `status_token` where there is none, to the orders that came before.
- **`0007_discount_codes.sql`** (discount codes): `email_subscribers.stripe_promotion_code_id` (nullable, unique where set), the Stripe code made for a subscriber. `orders.discount_cents` and `orders.discount_code` were added by `0005` and are written and read since the codes were built.

All three are applied to the development copy only, until the owner says otherwise. Their exact columns are in the files and in `src/db/schema.ts`.

| Where | Columns |
|---|---|
| new `checkouts` | `id`, `kind` (`cart`, `link`), `status` (`open`, `completed`, `expired`), `order_id` unique, `project_id`, `status_token` unique, `stripe_session_id` unique, `stripe_payment_intent_id`, `share_token`, `share_option`, `share_fingerprint`, `lines` jsonb, `subtotal_cents`, `customer_name`, `customer_email`, `customer_phone`, `delivery` (`ship`, `pickup`), `ship_to` jsonb, `offers` jsonb, `expires_at`, `completed_at`, `created_at`, `updated_at` |
| `orders` | `status_token` unique, `checkout_id`, `share_option`, `customer_phone`, `ship_to` jsonb, `shipping_service`, `discount_cents` default 0, `discount_code` |
| new `shipments` | `id`, `order_id`, `carrier`, `service`, `tracking_number`, `tracking_url`, `label_url`, `shippo_transaction_id` unique, `cost_cents`, `status`, `shipped_at`, `delivered_at`, `created_at`, `updated_at` |
| new `order_emails` | `id`, `order_id`, `shipment_id`, `kind`, `to_email`, `status`, `resend_id`, `error`, `created_at`, `sent_at` |
| `catalog_products`, `catalog_variants` | `shipping` jsonb, null = not set |
| `catalog_photos` | `option_values` jsonb, default `[]`, filled from the imported file names and each photo's linked variant |
| `shared_designs` | `ships_like_variant_id`, nullable (labs writes it; admin only reads this table) |

`orders.share_token` is unique today (one order per link); it stays so. Ship-from, the local delivery rule and handling are rows in the existing `settings`. The database is shared with labs: only additions, written by hand as `migrations/0005_storefront.sql` with the declarations added to `src/db/schema.ts`; never `drizzle-kit`. It is applied to the development copy only, until the owner says otherwise.

## Rules that bind every task

- Tests never call Stripe, Shippo, Resend, Shopify or labs: a fake for each.
- Never a key, a signing secret, a client secret, a pay or status token, or a customer's name, email or address in a log, an error message or a test snapshot.
- With its switch off, each site behaves exactly as it does today. That is the rollback.
- Admin: `npm run check`, then `npm run e2e`, then `npm run build:check`.

## Settled after the builder check (2026-12-16)

A second reader checked this document against the three repos. These settle what it found; where they differ from the text above, these win.

**Money and the webhook**

- **The paid check compares the pre-tax part only.** `amount_total` minus `total_details.amount_tax` must equal the frozen subtotal plus the amount of the stored offer whose id is `shipping_cost.shipping_rate` (0 for a pickup). The customer may pick any offered option, and a pickup's tax appears only at the card's ZIP, so the whole total cannot be compared with the last update's answer. Tax is stored as what Stripe took.
- **The batch locks the `checkouts` row** (`select … for update` by `order_id`) since the order does not exist yet, and the event's outcome is decided from that row: `paid` when it is open with no order, `already_paid` when the order holds this payment.
- **A refund that arrives before the order exists** finds the open checkout by the charge's `metadata.order_id` and waits, as today's code waits for a payment. **A dispute with no order** is recorded and raises a task for the owner naming the payment; no Stripe read is made for it.
- **Ending differs from changing.** A change is the row, then Stripe, then Stripe's answer stored; an end is Stripe first, then the row (an emptied cart's, and a link's other checkouts); a link's end also follows whatever session the row names by then, so a row is never left ended with a payable session.
- **One open checkout per link.** Starting a checkout for a link expires that link's other open checkouts and their sessions first. After a link's first payment its other checkouts are expired. If two payments land anyway, the second is recorded on the order that holds the link (`paid_twice`, with the existing refund task); the insert never fails on the unique `share_token`.
- **Session reuse for a checkout is keyed on the `checkouts` row.** `checkouts.updated_at` is the compare-and-set marker. A checkout has one session at a time; it is reused while the row is open, Stripe says the session is open, and a fingerprint of what cannot be updated in place (kind, delivery shape, return address, excluded methods, the Link flag, the API version) matches. Lines, address and offers are updated in place and are not in the fingerprint. Order of a change: the row, then Stripe, then Stripe's answer stored.
- **Tax follows admin's existing Settings switch,** exactly as `/pay` does. A pickup is refused with `retry` when the studio's tax location is not set.
- A frozen line whose variant was deleted before payment is inserted with its ids nulled; the order is never lost to a missing catalog row.
- The order's name: the shipping name, else the contact's, else the link's customer name, else "Website customer". Both `orders.address` (text) and `orders.ship_to` are filled from the stored address.

**The calls**

- The start call's answer also carries `publishableKey`, so the site's key can never disagree with admin's mode.
- `closed` is 409, the only code for it. Its `statusToken` is sent only when the request's `checkoutId` is the one that was paid; a caller holding only a link token gets `closed` with no token.
- A checkout that Stripe says is complete while the row is still open answers `closed` too.
- `shipping.mode` is `calculated`, `fixed`, `free` or `pickup` (the plan's `none` is `free`).
- `changes[].reason: 'quantity'` is used only when a quantity was clamped to 1 to 99.
- A frozen line is `{ variantId|null, productId|null, title, variantTitle, collection, quantity, unitCents, fromStock, imageSrc|null }`.
- Address check: name, line 1, city, a two-letter US state and a 5 or 9 digit ZIP. A Shippo failure is `no_rates`, never `address`. A link with fixed or free shipping makes no Shippo call.
- `/api/store/*` is public to the sign-in middleware and checks its own bearer secret.
- Rate limits are in memory per server instance: enough on one Mac. For go-live the limit across instances is a firewall rule, not a database counter ("Rate limits" above).

**Links**

- **"Ships like" stores a catalog variant.** `0005` adds `shared_designs.ships_like_variant_id` (nullable); labs writes it when a product is picked (task C2), and a calculated link is priced from that variant's boxes. A calculated link without it answers `no_rates`; open links made before this are a go-live item.
- **A link customer does not choose Pick up.** A shelf link ships (local delivery is offered when the address qualifies and the link's shipping is calculated). A fixed or free link has exactly one offer. An invoice with delivery `none` is the pickup shape.
- The link fingerprint covers `price_cents`, `currency`, `shipping_cents`, `shipping_weight_lb`, `ships_like`, `ships_like_variant_id`, `variant`, `finish`, `render`, `status` and `revoked_at`.

**Database, beyond the table above**

- Ids `varchar(255)`; tokens `varchar(64)` unique; cents `integer`; times `timestamptz`; enumerations `varchar(20)` with a named check.
- `checkouts.order_id` and `project_id` have no foreign key (the rows do not exist until payment). `orders.checkout_id` is unique. `order_emails` is unique on (`order_id`, `kind`) where `shipment_id` is null, and on (`shipment_id`, `kind`) otherwise.
- `discount_cents` and `discount_code` are written and read since discount codes were built ("Discount codes" above): the webhook writes them from Stripe's event, and orders, totals, the receipt, the emails and the order answer read them.
- An order made before this (typed in admin, carried over, paid on `/pay`) gets a `status_token` the first time an email is sent for it.

**Emails**

- A `queued` row older than ten minutes shows in the Emails tab as stuck, with Send again.

## Calls made in this design (the owner can change any)

- **No Link on the website checkout in the first test version.** With bank debit left out, Link adds a "Bank / $5 back" entry, and its "save my information" box comes ticked when the email is known, which makes Pay fail until a phone number is typed. One flag brings Link back.
- **Pickup is its own session shape**, chosen before the address step; switching between Deliver and Pick up makes a new session.
- **A custom link's customer is not offered Pick up** (Shopify's links had none).
- **Freight is priced per unit**: a freight product's flat price times its quantity; parcels in the same order ride with it at no extra charge.
- **A checkout lives 4 hours.**
- Cards, wallets and Klarna only on website carts, so an order always means paid.
- No payment when shipping cannot be priced.
- Purchase events: as built, the site's server sends Meta's and the browser sends Google's ("Purchase events" above). The first plan was the browser for both.

## Open for the owner

1. Link on or off (above).
2. Klarna shows on the sandbox but is "not activated" for live: activate it before go-live, or leave it out so test and live agree.
3. Stripe's own receipt email has no per-session switch: "Successful payments" must stay off in the live Dashboard.
4. Whether Apple Pay and Google Pay show inside the payment fields of a server-only session could not be tested on a Mac with no https. It needs a preview on a registered domain and a real phone.
5. Box sizes and weights per product, the local delivery radius and fee, and the email wording.
6. Whether a custom link's customer should be able to choose Pick up.

## Not settled by the spike

- A goods tax that did not follow the address was seen once and not reproduced in eleven later tries. The design never assumes tax: it stores what each update answers, and the go-live check includes "a Texas address shows no tax".
- What Stripe's server answers to a request that skips Stripe.js. The webhook's checks are the backstop.
