# The website's go-live: checklist

The day the website stops reading Shopify and takes payment on its own `/checkout` through Stripe, labs' custom links pay on that same page, and admin makes the orders, labels and emails. **Nothing here has been run on Production.** Written 2026-12-20 from the code and docs of admin (`storefront` and its branches), the site (`storefront`) and labs (`storefront`). Keep it current: a task that learns something the day needs adds a line here.

Form, as in `docs/swap-checklist.md`: steps in order; **every write has a dry run first**; **GO** marks the points where Dylan says go, and nothing after a GO runs without it; every part has an undo (section 6). No secret, connection string, database host or id, email address, street address or phone number goes in this file. Values live in Vercel, in Stripe, in Shippo and in the operator's own notes.

Words used below:
- **Admin** is `admin.squarage.com`. **The site** is `www.squarage.com`. **Labs** is labs' own Vercel project.
- **The switch** is the site's `NEXT_PUBLIC_CATALOG_SOURCE` (`admin` on, unset is Shopify). It is inlined at build, so changing it needs a new build. **Labs' switch** is `LINKS_CHECKOUT` (`site` on, unset is Shopify).
- `<project id>`, `<production branch>`, `<label>`, `<YYYY-MM-DD>`: as in the carry-over skill, "Against production, at the swap" ("Placeholders", "The connection"). `<copy branch>` is the Neon branch of the copy. **Production's label** and **the copy's label** are the first host labels found there (step 1 of section 3); never write them down here. The Neon CLI is `npx neonctl@9.15.5`, pinned.
- **The connection** is always a command substitution of `npx neonctl@9.15.5 connection-string` inside the same command: never typed, echoed, exported or written to a file.

---

## 1. Before the day

Nothing live changes in this section. Do it in any order, days ahead.

### 1A. The code

- [ ] 1. **Admin: the storefront branches are joined.** There is one branch, `storefront`. The orders work, the labels fixes, the discount codes (section 2D), the go-live work and the fix wave after the whole-branch review are all in it, each with its review. This step is a check: `git branch --no-merged storefront` names no `storefront-` branch.
- [ ] 2. **Admin: `main` is in `storefront`.** Done once on 2026-12-21 (merge `8791874` on `storefront`; a review found nothing live from `main` lost but the order page's own to-do list, which the orders redesign removes on purpose). This step is now a check: `git fetch` and `git merge-base --is-ancestor origin/main storefront` exits 0. If it does not, `main` has moved since: merge `origin/main` into `storefront` by hand, resolving each conflict so both sides' changes stay (never by taking one side), then for each of `main`'s new commits `git show <commit>` and confirm its change is in the merged files. Then the checks of step 3 again.
- [ ] 3. **Admin: the checks on the joined `storefront`**, each exit code read (never through `| tail`): `npm run check`, `npm run e2e`, `npm run build:check`. All 0.
- [ ] 4. **Admin: one more local walk against the sandbox** (payments skill, part B, steps 5 to 17, on the copy): a card order on `/pay`, a website cart and a custom link through the site's `/checkout` on `127.0.0.1:3000`, and **an office order paid on the site's `/pay/<token>`** (with `PAY_LINK_BASE=http://127.0.0.1:3000` in the local settings for that walk: the copied link reads the site's address, and `127.0.0.1:3100/pay/<token>` redirects to it). The payments skill's "Still owed against real Stripe" stays open until section 5.
- [ ] 5. **The site: checks on `storefront`.** `npm run build`, `npm run lint`, and every verify script, all fifteen, each exit code read (`npx tsx scripts/<name>`): `verifyAnalyticsAddress.ts`, `verifyCart.ts`, `verifyCatalogAdapter.ts`, `verifyCheckoutContract.ts`, `verifyCheckoutPage.ts`, `verifyConsoleGeometry.ts`, `verifyDevStorefront.ts`, `verifyLinkCheckout.ts`, `verifyOrderReceipt.ts`, `verifyPoseColors.ts`, `verifyPurchaseEvent.ts`, `verifyQuoteEmails.ts`, `verifySharedContract.ts`, `verifyShelfGeometry.ts` (run as the site's CLAUDE.md says: `check <baseline>`), `verifyWording.ts`. `ls scripts/verify*.ts` in the site must list no other. `git log storefront..origin/main` is empty.
- [ ] 6. **The site: a build with the switch unset is today's site** (the rollback). Push `storefront` to `staging` with the switch unset on Preview, wait for the green preview build, look at it from a phone off the studio network (`*.vercel.app` does not load on it): products, cart, a Shopify checkout opens, `/checkout` redirects to `/products`, a test `/custom/<token>` pays through Shopify.
- [ ] 7. **Labs: checks on `storefront`.** `npx tsc --noEmit -p tsconfig.json`, `npm run build`, `npx tsx scripts/verify-site-links.ts`, `verify-shares.ts`, `verify-shopify-off.ts`, `verify-shopify-mode-sql.ts`, `verify-dev-storefront-guard.ts`, `verify-clear-copy-shopify.ts`.
- [ ] 8. **Labs' ship flow: Dylan decides** (labs' docs name none; its `staging` and `main` are at the same commit). Ask whether it is `staging` then `main`, as on the site, and write it in labs' CLAUDE.md.
- [ ] 9. **Labs' code can go to Production before the day, switch unset.** In `shopify` mode its SQL is unchanged (checked by `verify-shopify-mode-sql.ts`) and never names admin's new columns. That leaves one switch for the day.

### 1B. Accounts and keys (names only; each set by Dylan)

- [ ] 10. **Stripe, live account.** Make, in the live Dashboard:
  - a **restricted live key** (`rk_live_`) with Checkout Sessions write and read (create, update, expire, retrieve), Tax settings read and Tax registrations read (without the two tax reads Settings says "Could not check Stripe Tax." and the tax switch cannot go on), **Promotion codes: Write** and **Coupons: Read** (discount codes, section 2D step 3: admin makes a welcome code and switches it off), so the key is made once;
  - the **live publishable key** (`pk_live_`), same account;
  - the **live webhook endpoint**: `https://admin.squarage.com/api/stripe/webhook`, payload **Snapshot**, API version **`2026-11-18.endive`**, exactly seven events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`. Create it **disabled** (or on the day): until its signing secret is on Production every delivery answers 500;
  - the **live tax location** for pickups: `POST /v1/tax/locations`, `type=performance`, the studio's pickup address, with the live key (no Dashboard page). Its `taxloc_` id is `STRIPE_TAX_PICKUP_LOCATION`. Never the sandbox's.
- [ ] 11. **Stripe account settings to confirm (live).**
  - **Tax:** head office address set, the California registration active, so Settings says nothing under the tax switch.
  - **Payment methods:** the default configuration offers card, Apple Pay, Google Pay, Klarna, Link and bank debit (ACH). **Cash App Pay and Amazon Pay are already off** on the live account (confirmed by the orchestrator before 2026-12-20). Affirm off. `/pay` sends no list; the website's cart and link sessions leave bank debit out. **An office order paid on the website (`/pay/<token>` there) sends no list either, as `/pay`: it offers bank debit whenever the account does.** A bank payment reads "confirming" on the done page for days, then paid. Ruled 2026-12-21: it stays, as `/pay` (the card fee on a large order matters). The receipt then says it is waiting for the bank, and the confirmation email comes when the payment clears. It is not proven in the site's card fields: the sandbox proof before 4C step 4b covers one bank payment. If it cannot be made to work there, it is left out by a small change in admin (`orderSession.ts`, with its test). Before turning on any method that settles later for a cart, the site's done page must change first (it empties the cart on `confirming`).
  - **Receipts off:** Settings, Business, Customer emails, Payments, "Successful payments" off, so the customer gets one email, admin's.
  - **Payouts:** a bank attached; Dylan confirms which in the Dashboard.
  - **Statement descriptor:** keep or change.
- [ ] 12. **Apple Pay and Google Pay: register the payment method domains** (live Dashboard, Settings, Payment methods, Payment method domains): `www.squarage.com` (the website's Payment Element: carts, links, and office orders once 4C step 4b is done). **`admin.squarage.com` (`/pay`, embedded Checkout) is needed only while admin's own `/pay` is in use**: from the Stripe GO until `PAY_LINK_BASE` is set (4C step 4b), and again if that step is ever undone. If no pay link is sent to a customer in that window (4A step 13), it can be left out. The apex only if a customer can ever be on it (it redirects to www today). Registering in live also registers in the sandboxes. Unproven until the first real wallet payment (section 5).
- [ ] 13. **Shippo live key** (`shippo_live_`). Admin's checkout offers UPS only; the old Shippo live key is kept (Dylan, 2026-12-21): the regenerate step is dropped. (That key was once pasted into a chat. Regenerating it in Shippo stays possible at any time.) In the live Shippo account UPS must be active (1D step 26); USPS, if on, shows only in the office's label prices. Read one residential and one commercial quote there (rates only, nothing bought) for a residential surcharge.
- [ ] 14. **Resend:** the live admin already holds its three variables. The sending domain is verified for the from address. **Click tracking and open tracking are both off for the sending domain** (2D step 4): they must be off before the first order email of any kind, so before 4C step 2a. Nothing else is new unless the from address changes.
- [ ] 15. **The store feed's bearer secret:** one long random secret, admin's `STORE_API_SECRET` and the site's `ADMIN_STORE_SECRET`, the same value, Production only. A different one on Preview if a preview ever reads admin.
- [ ] 16. **Vercel: confirm admin's project runs on Fluid compute** (project Settings, Functions) **and read the plan's ceiling for `maxDuration`.** The code sets its own limits of 30 and 60 seconds on every page and route that calls Stripe, Shippo or Resend (`src/store/functionLimits.test.ts`), never above 60, the most a project not on Fluid may set. On Fluid the Hobby ceiling is 300: then the order page may rise to 120, so a label's whole buy (up to about 90 s at Shippo's limits) fits in one press. Without Fluid, a page or route with no limit of its own stops at 10 s.
- [ ] 17. **Meta:** rotate the CAPI token before the day (section 7), so the new one goes on the site with the switch.
- [ ] 18. **Subscribers that differ only in case or spaces, counted on Production** (read only; counts, never an address): `npx neonctl@9.15.5 psql <production branch> --project-id <project id> -- -c "select count(*) as groups, coalesce(sum(n), 0) as rows from (select count(*) as n from email_subscribers group by lower(btrim(email)) having count(*) > 1) d"`. Since the subscribe endpoint matches an address trimmed and without case, such a group is one person: a sign-up finds one of its rows. 0 groups: nothing to do. More: **leaving them is harmless** (a sign-up finds and updates the group's rows; nothing else reads them). Nothing here deletes. If Dylan wants one row each, any removal is a write: one `delete from email_subscribers where id = '<id>'` per row, each id read to Dylan first and the statement read back to him before it runs, by id, never by address.
- [ ] 19. **Stripe, the live account's active promotion codes.** List them in the live Dashboard (Product catalog, Coupons, Promotion codes). **Any active code works on a website cart's checkout**: switch off every one that should not.
- [ ] 20. **A rule for the owner, from the day on: never make a code that can bring an order to $0** (100% off, or a fixed amount as large as an order). Such a payment makes no order in admin, only the "payment could not be read" to-do: there is no $0 order path, by a written rule (section 2D, "Rules from the day on").

### 1C. Admin's Settings and products on Production

Step 21's choice comes first: if it is "on the copy", the copy's set-up is entered and checked **before section 3 step 7** (inside 4A step 4), which carries it. The rest (and step 21 if it is "by hand") comes after admin's deploy, at 4A step 8.

- [ ] 21. **The shipping set-up: a first one is on the copy, and Dylan refines it.** On 2026-12-21 `scripts/fill-shipping.ts` wrote it there, from what Shopify had: all 14 products as Boxes (nine as the Shipping card suggests, the piece plus 2 in a side at Shopify's weight; the five Warped pieces with the flat-pack boxes Dylan gave, the shoe rack by Size), Local delivery (on, 10 miles, $20, free for orders of $250 or more) and Handling ($0). `scripts/copy-shipping-setup.ts --e2e` now reads all 14 as Boxes and none as "Shipping not set". The boxes are a start ("I will refine later"): each is corrected on its product's Shipping card. Two ways to get it to Production, Dylan's choice:
  - **On the copy, then carried** (section 3 step 7): set each product's Shipping card (Boxes, with "Boxes differ by" where the size changes them, or Freight), Settings' Local delivery and Handling on the copy at `127.0.0.1:3100`; the script copies them to Production by id. Checked first on the copy with the Products grid (no orange "Shipping not set" on a product On the website).
  - **On Production by hand**, product by product, after admin's deploy. The script is then not run.
  Set up on the copy after section 3 step 7 has run? Run 3.7 again: it fills only what is still empty. Either way **Settings, Ships from is typed on Production by Dylan**: the studio's name, address, phone and the studio's email (USPS needs it). The script never copies it. Unset Ships from makes every cart `no_rates`.
- [ ] 22. **Settings, Payments:** the tax switch. Decided 2026-12-21: the carrier's charge at cost is not taxed, local delivery is; the tax switch goes ON at the Stripe GO. After the Stripe keys the card says Live mode and nothing under the switch.
- [ ] 23. **Settings: lead time and who build tasks go to** are as Dylan wants.
- [ ] 24. **Products, a last look at each one On the website:** title, price per variant, options, photos in the right boxes (the finish slideshows read `option_values`, section 3 steps 7 and 8), "On the website" only for what should sell, each price compared with Shopify's today. The Products grid shows no "Shipping not set".

### 1D. For the owner to know, and to tell the other two users

- [ ] 25. **The new order page shows less of an order's project.** The redesigned order page hides an order's Links and its Notes as well as its to-do list. Nothing is deleted, but after the deploy no page shows an order's Links or Notes: an order's project page opens the order, and the Projects list leaves orders' projects out. Only its to-dos can still be reached, on To-dos. Copy out anything still needed before the deploy. Tell the other two users before admin's deploy (4A).
- [ ] 26. **UPS must be switched on in Shippo** (1B step 13). The website's checkout offers UPS only, so without it no cart with boxes can be priced: the customer reads "We couldn't price shipping to this address." and cannot pay (local delivery and Pick up still work). The proof saw UPS refused on the test key, for a single box too.

---

## 2. Environment variables

Names only. "Prod" is Vercel's Production, "Prev" Preview, "Local" a developer's `.env.local`. **Not before GO** is Dylan's standing rule.

### 2A. Admin

| Name | What for | Secret | Where | Missing or wrong |
|---|---|---|---|---|
| `DATABASE_URL` | Neon, the app and every script | yes | Prod (production), Prev and Local (the copy) | the app cannot start |
| `NEXTAUTH_SECRET` | sign-in sessions | yes | all | sign-in fails |
| `NEXTAUTH_URL` | the base of `/pay` links and Stripe's return to `/pay`, while `PAY_LINK_BASE` is unset | no | **missing on Prod today**; Prev, Local | an order holding a pay link fails to render. **Set on Prod with the other variables that are not Stripe (4A step 3)**, before the first order page is checked |
| `STRIPE_SECRET_KEY` | Stripe | yes | Prod: live restricted key, **not before GO**. Prev and Local: sandbox only | unset: payments off, pay pages closed, the website's start call answers `retry`. On Production a key that is not a live key is refused before any call ("Only a live Stripe key is used in production."), and a live key is refused everywhere else |
| `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` | Stripe.js on `/pay`; sent to the site in the start call's answer | no | Prod `pk_live_`, **not before GO**; Prev, Local `pk_test_` | pay pages closed, Settings says so |
| `STRIPE_WEBHOOK_SECRET` | the webhook's signature check | yes | Prod: the live endpoint's, **not before GO**; Prev: the preview endpoint's | every delivery answers 500, Stripe retries |
| `STRIPE_TAX_PICKUP_LOCATION` | a pickup taxed at the studio | no | Prod: live `taxloc_`, **with the Stripe keys** | with the tax switch on: a website pickup is refused (`retry`) |
| `PAY_LINK_BASE` | the website's origin (`https://www.squarage.com`). Set: a pay link reads `https://www.squarage.com/pay/<token>`, the customer pays on the website, and admin's own `/pay/<token>` answers with a redirect there | no | Prod: **set at 4C step 4b, not before** (the website's `/pay/<token>` page exists only from its switch). Unset on Prev. Local: only for the walk of 1A step 4 | unset: links are admin's own `/pay`, as before. Invalid (not an https origin with no path): ignored, Settings says so |
| `STRIPE_API_BASE`, `SHIPPO_API_BASE` | tests' fakes | no | **never deployed** | honoured only with a test key, never in production |
| `STORE_API_SECRET` | bearer for `/api/store/*` | yes | Prod (= the site's `ADMIN_STORE_SECRET`), Local | unset: 401 to everyone, the site shows no products |
| `STORE_SITE_URL` | the site's origin: Stripe's return, receipt links in emails | no | Prod `https://www.squarage.com`, **set at 4C step 2a, not at admin's deploy**; Local | unset: the start call answers 503; no order email is built ("Not sent: the website's order page is not switched on yet."), and the Receipt link card shows no link |
| `STORE_PHOTO_ORIGIN` | the origin photo addresses in the feed point at while `PHOTO_BACKUP=on` | no | Prod `https://admin.squarage.com` | unset while the backup is on: the feed answers 503 (no products on the site) |
| `PHOTO_BACKUP` | `on`: photos from the repo backup, uploads paused | no | Prod and Prev, **on today** | off while the store is suspended: photos point at the suspended store |
| `BLOB_READ_WRITE_TOKEN`, `NEXT_PUBLIC_PHOTO_HOST` | the photo store; the optimizer's host (build time) | token yes | Prod (set) | uploads off; photos full size |
| `SHIPPO_API_KEY` | carrier rates and labels | yes | Prod `shippo_live_`, **not before the Stripe GO** (4A step 9a); Local `shippo_test_` | unset: every carrier quote fails, a cart with parcels is `no_rates`, and the office reads "Shippo is not set up yet." |
| `STORE_TEST_FLAT_RATE_CENTS` | dev stand-in rate | no | Local only | always off in production |
| `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_REPLY_TO` | all mail | key yes | Prod (set) | unset key: mail off, confirmations wait |
| `MAIL_ALLOWED_TO` | outside production, the one address mail may reach | no | Local, Prev | unset: nothing sent outside production; ignored in production |
| `STUDIO_TEXT_NUMBER` | the number in the Ready for pickup email | no (never written in the repo) | Prod | unset: "Reply to this email to pick a time." |
| `LABS_URL` | Open labs link on Orders | no | Prod (set) | the link is not shown |
| `EMAIL_CAPTURE_API_KEY`, `ALLOWED_ORIGINS` | the welcome popup's endpoint | key yes | Prod (set) | 401; a list that is set and lacks the www origin fails the popup (unset, the default names `https://www.squarage.com`) |
| `SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_ADMIN_ACCESS_TOKEN` | the popup's Shopify code, until `DISCOUNT_CODES=stripe` (2D step 5); not read after | token yes | Prod (set) | no code minted |
| `DISCOUNT_CODES`, `STRIPE_WELCOME_COUPON` | which code a new subscriber is mailed, and the coupon a Stripe code is made under (section 2D has their table) | no | Prod: the coupon's id before the day, `DISCOUNT_CODES=stripe` only at the site's switch (2D step 5). Prev, Local: `stripe` and the sandbox's coupon | 2D's table |
| `VERCEL_ENV`, `NODE_ENV` | set by Vercel, never by hand. Production, for the Stripe, Shippo and mail guards alike, is both `production`: a laptop running `next dev` or a script is never production. `npm run start` on a pulled Production settings file would be (it sets `NODE_ENV=production` itself, and the file names `VERCEL_ENV`), so **a Production settings file is never pulled onto a laptop**. One command reaches live Stripe from a laptop, the import of 2D step 6, and its `--production` flag says so itself | no | Vercel's | |
| `NEXT_PUBLIC_SHOPIFY_DOMAIN`, `NEXT_PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN` | read by two scripts only (`scripts/import-shopify.ts`, `scripts/backup-photos.ts`), never by the app | public token | Local only | those two scripts stop |
| `E2E_DATABASE_URL`, `E2E_ALLOWED_DB_HOST`, `NEXT_DIST_DIR`, `TURBOPACK` | tests and the build | | Local only | `TURBOPACK` set stops the build on purpose |

### 2B. The site

| Name | What for | Secret | Where | Missing or wrong |
|---|---|---|---|---|
| `NEXT_PUBLIC_CATALOG_SOURCE` | **the switch**, inlined at build | no | Prod: `admin` **at the GO only**; Prev: unset | unset: Shopify, exactly today |
| `ADMIN_STORE_URL` | admin's origin for the feed and checkout; an allowed photo host | no | Prod `https://admin.squarage.com` (before the GO it only adds an allowed image host to the build) | admin mode with it unset: no products; malformed stops an admin-mode build |
| `ADMIN_STORE_SECRET` | bearer to admin (= `STORE_API_SECRET`) | yes | Prod | admin mode: no products |
| `ADMIN_PHOTO_ORIGIN` | a second allowed photo host: the photo store's origin (`https://` and the host admin's `NEXT_PUBLIC_PHOTO_HOST` names) | no | Prod, **set from the start** (4C step 1) | a photo that is not in admin's backup goes out with the store's own address, and `next/image` refuses it |
| `NEXT_PUBLIC_SHOPIFY_DOMAIN`, `..._STOREFRONT_ACCESS_TOKEN` | Shopify mode | public token | Prod: **keep** (the rollback) | Shopify mode shows no products |
| `NEXT_PUBLIC_META_PIXEL_ID`, `META_CONVERSIONS_API_ACCESS_TOKEN` | Meta pixel and CAPI | token yes | Prod | empty: no pixel; CAPI sends nothing |
| `META_TEST_EVENT_CODE` | CAPI to Test Events | no | **only for the Test Events check**, then removed | left on: real events go to the test view |
| `NEXT_PUBLIC_GA_MEASUREMENT_ID` | an empty string turns GA and Clarity off | no | Prod: never an empty string | |
| `LABS_API_URL` | `/custom/<token>` reads links from labs | no | Prod, Prev | `/custom/<token>` cannot load |
| `SMTP_USER`, `SMTP_PASS`, `CONTACT_EMAIL` | contact and quote forms | pass yes | Prod (set) | forms fail |
| `NEXT_PUBLIC_ADMIN_API_URL`, `NEXT_PUBLIC_EMAIL_API_KEY` | the welcome popup's call to admin | public key | Prod (set) | "Email API key missing" |

No Stripe key lives on the site: the publishable key comes from admin's start call.

### 2C. Labs

| Name | What for | Secret | Where | Missing or wrong |
|---|---|---|---|---|
| `LINKS_CHECKOUT` | **labs' switch**: `site` pays links on the site | no | Prod: `site` **at its GO only**, after the site's switch | set while the site is in Shopify mode: every Pay Now lands on `/products` |
| `NEXT_PUBLIC_SITE_URL` | the public site's address in links | no | Prod unset is right | |
| `DATABASE_URL`, `NEXTAUTH_SECRET` | the shared database, sign-in | yes | Prod | |
| `SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_ADMIN_ACCESS_TOKEN` | draft orders in Shopify mode | token yes | Prod: **keep** (the rollback) | |
| `SENDER_TOKEN` | the AltMill sender's bearer | yes | Prod (unchanged) | |

### 2D. Discount codes

A welcome code is a Stripe promotion code, 10% off the items (nothing off shipping), valid 30 days, one per subscriber. Admin makes it when the website's popup subscribes someone, and mails it. The customer types it on the site's checkout; Stripe applies it. The detail is in admin's storefront skill ("Discount codes") and its email-capture skill.

| Name | What for | Secret | Where | Missing or wrong |
|---|---|---|---|---|
| `DISCOUNT_CODES` | which code a new subscriber gets: `shopify` (also when unset) or `stripe` | no | Prod: **unset until the site's switch**, then `stripe` (step 5 below). Prev and Local: `stripe` | `stripe` while the site still checks out in Shopify: the code mailed does not work there. Unset after the switch: a Shopify code is mailed, which does not work in Stripe's checkout |
| `STRIPE_WELCOME_COUPON` | the id of the coupon every welcome code is made under; read only with `stripe` | no | Prod: the live account's coupon. Prev and Local: the sandbox's | unset, or a coupon of the other Stripe mode: no code is made, the subscriber is stored `PENDING` and gets no welcome email |

**The migration.** `0007_discount_codes.sql` adds one nullable column to `email_subscribers` and one index over the rows that hold it. It writes no row and changes nothing for the code running before it. **It goes on Production before the discount-codes code reaches `main`, whatever `DISCOUNT_CODES` says**: with the code and without the column, every new sign-up from the popup answers an error, also in Shopify mode. It rides in section 3 step 5 with the others.

**The steps**, in this order. Steps 1 to 3 can be done any day before (1 rides in section 3, 3 is part of 1B step 10). Step 4 is done before **4C step 2a** (the first order email). Steps 5 and 6 belong to the site's switch and are called from **4C step 3a**; step 7 is **section 5 step 2**.

- [ ] 1. **Migration `0007` is on Production** (section 3 step 5), before admin's deploy (4A).
- [ ] 2. **The coupon on the live Stripe account.** In the live Dashboard make a coupon with the id `squarage-welcome-10`: 10% off, duration once, not limited to first-time customers, **no redemption limit and no end date on the coupon** (a limit of uses on it would stop every welcome code once it is reached, and an end date would stop them all that day; each code carries its own 30 days). It exists in the sandbox only. Put its id in `STRIPE_WELCOME_COUPON` on Production.
- [ ] 3. **The live key's permissions.** Production's restricted key holds **Promotion codes: Write** (making a code and switching one off) and **Coupons: Read**: 1B step 10 lists them, so the key is made once. If the key was made without them, add them to it now. A plain secret key needs nothing more. Without them every subscriber is stored `PENDING` and no code is switched off.
- [ ] 4. **Resend: click tracking AND open tracking are off for the sending domain** (in Resend, the sending domain's own settings), **before the first order email of any kind**, so before `STORE_SITE_URL` is set on admin (4C step 2a). Every order email carries the customer's `/order/<token>` address, a bearer that never expires, and the welcome email's link carries the code after a `#`, which never reaches a server. With click tracking on, Resend rewrites each link and the whole of it passes through Resend and is kept there. Open tracking adds a picture that tells Resend when and where a customer read their mail. Neither is ever switched on later, for marketing numbers or anything else (the emails skill has it as a standing rule).
- [ ] 5. **At the site's switch (4C step 3a), not before:** set `DISCOUNT_CODES=stripe` on admin's Production and redeploy. From then a new subscriber is mailed a Stripe code, and the Emails tab's Welcome sample shows the link as it is sent (`https://www.squarage.com/products#discount=…`). Check it there. Until then the email's link is `https://www.squarage.com/products?discount=…`: both go to the products page.
- [ ] 6. **The codes already mailed, once.** Welcome codes mailed in the last 30 days were made in Shopify and do not work in Stripe's checkout. `scripts/import-welcome-codes.ts` gives each a Stripe code of the same text for the days it has left. **The bare command counts the copy, not Production.** So the dry run is already Production's: `npx tsx --conditions=react-server scripts/import-welcome-codes.ts --production`, with `DATABASE_URL` (the connection, pooled, as in section 3 step 6), `STRIPE_SECRET_KEY` (the live key) and `STRIPE_WELCOME_COUPON` (the live coupon's id) all three given in the command's own environment, never typed where they are kept or printed (the script's first lines say how; it refuses a test key on production and a live key anywhere else; `--production` is what lets a laptop use the live key, so name no `VERCEL_ENV` or `NODE_ENV` in the command). Its first lines name production's label and the key's kind (live); it prints counts only and writes nothing. Stop if the label is not production's. Read its counts to Dylan. **Then, on his go only,** the same command, the same three values, with `--apply --host <label>` added: the label is the one that dry run printed. If a run stops part way, run it again: it keeps what the first run made. It cannot tell a code that was already used in Shopify: that code works once more.
- [ ] 7. **One real code, as part of section 5's website order:** subscribe in the popup with an address that has never subscribed (one of Dylan's own; an address that has subscribed before is answered "already subscribed" and gets no new email). Open the welcome email, look for a `WELCOME10-` code in it, follow its link, and see the code on the checkout with 10% off the items. After the order is paid the code reads inactive in the live Dashboard (admin switches its own code off; allow a minute).

**Rules from the day on.**
- **No code may bring an order to $0** (1B step 20). Admin's own codes cannot. A code made by hand in the Dashboard works on a cart too (1B step 19), so none is ever made at 100% off or for an amount as large as an order. There is no $0 order path: such a payment makes no order, only the "payment could not be read" to-do, and the order is typed by hand.
- **A custom link's checkout takes no code.** A link paid with a discount all the same makes its order from what Stripe took and raises the "amount does not match" to-do.
- **An order paid with a code gets no payment link.** The order page says why: a link would charge the full price.
- **A to-do "A discount code could not be switched off after a payment used it…"** names a promotion code by its id: switch that code off in the Dashboard. A welcome code has no use limit of its own.

**Undo.** Unset `DISCOUNT_CODES` on Production and redeploy: new subscribers get Shopify codes again, which only Shopify's checkout takes, so this is undone together with the site's switch (section 6). Codes already made in Stripe stay there and keep working in Stripe's checkout until they expire or are used. The migration stays; it is additive.

---

## 3. The database

Production has the swap's four migrations and the product copy of 2026-12-16 (3 collections, 14 products, 84 variants, 134 photos). It lacks `0005_storefront.sql`, `0006_order_steps.sql` and `0007_discount_codes.sql` (section 2D). **Never `drizzle-kit`, never `npm run db:push`**, in any folder, also after a rollback. Every command runs from a working copy of admin on the joined `storefront` (never from `~/code/admin_squarage`). Read each script's first lines before each step: the database label it names and whether it writes.

**Why the migrations are safe for the live code.** `0005`: three new tables (`checkouts`, `shipments`, `order_emails`) and nullable or defaulted columns (on `orders`, `catalog_products.shipping`, `catalog_variants.shipping`, `catalog_photos.option_values` default `[]`, `shared_designs.ships_like_variant_id`); only `create ... if not exists` and `add column if not exists`. `0006`: two nullable columns on `orders`. Live admin and live labs never name them. **The new admin code does not run without `0006`**, so both come before admin's deploy. **Every migration the joined `storefront` holds (`0005`, `0006`, `0007`) is applied before that code reaches `main`, whatever `DISCOUNT_CODES` says**: drizzle names every declared column in an insert, so on a database without `0007`'s column the public subscribe endpoint answers 500, even on the Shopify path. The migrations are tied to the merge (4A step 4 before step 5), never to the Stripe switch.

- [ ] 1. **Labels.** Record the copy's label and production's expected label (carry-over skill, step 1). Stop if they are equal.
- [ ] 2. **Snapshot.** `npx neonctl@9.15.5 branches create --project-id <project id> --parent <production branch> --name before-storefront-<YYYY-MM-DD> --no-compute --no-secrets`. Restoring from it rolls back every table, labs' included: a disaster only.
- [ ] 3. **Rehearsal (recommended):** a throwaway branch of production (carry-over skill, "The rehearsal"), steps 4 to 10 on it, read, then delete the branch.
- [ ] 4. **Migrate, dry run** (direct connection, no `--pooled`):
  `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id>)" npm run migrate`
  Its `Database:` line names production's label and says `Dry run`; `Pending:` lists exactly the expected files; no "Changed since applied" line. Read it to Dylan.
- [ ] **GO (database).**
- [ ] 5. **Migrate, apply:** the same with `-- --apply --host <label>`. One `Applied:` line per file, each one transaction. Then the dry run again: `Pending: none`.
- [ ] 5a. **The schema, read from Production** (read only, pooled): `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" npx tsx --conditions=react-server scripts/verify-schema.ts`. Its first line names production's label. One line per table, exit 0. A column the new code names and the database lacks fails here, before the code is live.
- [ ] 6. **Store health, first read** (read only, pooled): `DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/check-store-health.ts --production`. Its first line names production's label. On a database with no website order yet every count is 0 (exit 0). This proves the reads work before they matter.
- [ ] 7. **Shipping set-up from the copy** (only if 1C step 21 chose "on the copy"). Both connections pooled, in the one command:
  `SOURCE_DATABASE_URL="$(npx neonctl@9.15.5 connection-string <copy branch> --project-id <project id> --pooled)" DATABASE_URL="$(npx neonctl@9.15.5 connection-string <production branch> --project-id <project id> --pooled)" npx tsx scripts/copy-shipping-setup.ts --production`
  Its first lines: `Source:` the copy's label, `Target:` production's label, `Dry run`. Then one line per product (its handle, Boxes or Freight, copy or why not), the photos' option values, the settings (`local_delivery`, `shipping_handling` copied; `ship_from` never, with whether it is set on the target), and the totals. A product listed "not in the target" or with variants that do not match is skipped by id: decide it by hand. Read it to Dylan; on his word, the same command with `--apply --host <label>` (production's label). It fills only what is still empty, in one transaction; then the dry run again: "nothing left to copy".
- [ ] 8. **Photo option values** (pooled), dry run, then apply on Dylan's word:
  `DATABASE_URL="$(… <production branch> … --pooled)" npx tsx scripts/backfill-photo-options.ts --production`
  then `... --production --apply --host <label>`, then the dry run once more. It fills every photo still `[]` from its file name and variant; a photo step 7 filled is left as it is. Without it the shelf pages find no finish's photos.
- [ ] 9. **Order steps backfill** (pooled), dry run with `--list`, then apply. **Run it in the minutes before the merge (4A step 5), not days ahead:** it writes only orders that have no step, so an order it sets and the old code then moves keeps the step it was given.
  `DATABASE_URL="$(… --pooled)" npx tsx scripts/backfill-order-steps.ts --production --list`
  then `... --production --apply --host <label>`. Sets each old order's step and days, gives every order a receipt link, renames order projects. Prints counts and numbers only.
- [ ] 10. **After admin's deploy (4A step 6):** the steps backfill's dry run again. It must list nothing; if it lists orders (written by the old code meanwhile), apply once more. **What this does not catch:** an order that step 9 gave a step and the old code moved afterwards (marked delivered, say) before the deploy. It has a step, so the backfill leaves it. Look at the orders changed that day and set their step by hand on the order page. **After a rollback and a second roll forward, run step 9 again:** orders the old code made meanwhile have no step and no receipt link.

**Checks after:** Orders shows the carried orders at their steps; an order's Receipt link card says "The website's order page is not switched on yet." (it shows the link from 4C step 2a on); the Products grid shows each product (and, after step 7 or by hand, no "Shipping not set" on one On the website).

---

## 4. The order of the switch

**Why this order.** Each step leaves every page a customer can reach working:
- **Admin first.** With the new code `/api/store/*` exists, but nothing calls it until the site's switch. The migrations precede it.
- **Stripe keys on admin before the site's switch**, else the site's checkout answers `retry` for every customer.
- **The site's address on admin (`STORE_SITE_URL`) just before the website's GO, not at admin's deploy.** Every order email links to the website's order page, which exists only from the site's switch. Set earlier, admin would mail customers a link that opens nothing.
- **The live Shippo key with the Stripe keys.** Before them no website order exists to ship, and a label costs real money.
- **The pay link base (`PAY_LINK_BASE`) after the site's switch, never before.** Set, every pay link and admin's own `/pay` point at the website's `/pay/<token>` page, which exists only once the site is in admin mode.
- **Then the site's switch.** Labs is still in Shopify mode and its links still carry Shopify checkout addresses, which the site follows in admin mode as before.
- **Labs last.** In `site` mode a link's Pay Now goes to `/checkout?link=…`; with the site still in Shopify mode that page redirects to `/products`.

### A. Admin

- [ ] 1. **Code ready:** 1A steps 1 to 4 done.
- [ ] 2. **Tag the live admin:** `admin-v2-pre-storefront-<YYYY-MM-DD>` on `origin/main`, pushed.
- [ ] 3. **Variables on Production that are not Stripe** (nothing reads them until the code is there): `STORE_API_SECRET`, `STORE_PHOTO_ORIGIN`, `STUDIO_TEXT_NUMBER`, `NEXTAUTH_URL` (`https://admin.squarage.com`: an order holding a pay link does not draw without it, and step 7 draws order pages). Leave `PHOTO_BACKUP=on`. **Two are left out on purpose:**
  - **`STORE_SITE_URL` is not set here.** It is set, with a redeploy of admin, at 4C step 2a, before the website's GO. Every order email is built around the website's `/order/<token>` page, and the live website has no such page until its switch. So until then **no order email and no receipt link can be sent from admin**, which is what is wanted. What the office sees until then: an order's Receipt link card says "The website's order page is not switched on yet." A pressed email (Shipped, Ready for pickup, the receipt, a step's email) is recorded "Not sent: the website's order page is not switched on yet." It can be sent again once the website's switch is confirmed (4C step 4). Tell the other two users.
  - **`SHIPPO_API_KEY` is not set here.** The live key goes on at the Stripe GO (step 9a). Until then Get label prices says "Shippo is not set up yet." and no label can be bought. Tracking can still be typed by hand.
- [ ] 4. **The database:** section 3, steps 1 to 9. Every migration applied before step 5: the new code's subscribe endpoint answers 500 on a database that lacks one.
- [ ] **GO (admin's deploy).**
- [ ] 5. **Merge `storefront` into `main` and push**, as at the swap: in a throwaway worktree of `origin/main`, `git merge --no-ff storefront` (first parent the old `main`, so the undo of the merge is one `git revert -m 1 <merge>`), push, remove the worktree. **If the merge is ever undone: first revert every commit made on `main` after the merge, newest first, then the merge.** A later commit that changed a file the merge added makes the merge's revert stop on a conflict. Never in `~/code/admin_squarage`. Vercel builds Production (webpack; do not change the build command).
- [ ] 6. **Section 3, step 10.**
- [ ] 7. **Checks, signed out and signed in, no Stripe yet:** Orders and an order page draw; the Shipping page draws; Settings, Payments says "Payments are not connected yet."; the Emails tab shows the templates and the wordmark (load `/images/email/wordmark.png` signed out). The feed: `GET /api/store/catalog` with the bearer answers 200 with the products On the website (from the operator's machine, the secret in the environment, never printed). **One photo:** `GET /api/store/photo/<a photo id from the feed>` answers 200 `image/jpeg`, signed out. The route reads the backup from the function's own disk. The build traces all 134 backup files into that function, and `next.config.ts` names them (`outputFileTracingIncludes`, checked by a test). This is the first run on Vercel, so look once. The photo route answers without any secret from now on: set its firewall rule today (step 12, admin's list).
  - **Mail from Production.** Emails tab, any template, "Send me a test": it must say "Test sent to you." and the email must arrive. An answer that starts "Held" means admin's functions do not see that they are Production (`VERCEL_ENV` and `NODE_ENV`, which Vercel sets): **stop and roll back.** The same would hold every welcome email now, and refuse the live Stripe and Shippo keys later.
  - **The popup, the one public thing that is live today.** One sign-up in the website's popup with an address that has never subscribed. The popup says it worked (the call answers 200). The row is on the Emails tab's subscriber list. The welcome email arrives with a `WELCOME10-` code (a Shopify code: `DISCOUNT_CODES` is still unset). No email, or an error in the popup: stop and roll back.
- [ ] 8. **Settings and products on Production:** 1C step 21 if it is "by hand", and steps 22 to 24 (Ships from typed by Dylan; shipping on every product, by step 3.7 or by hand; local delivery, handling, prices).
- [ ] **GO (Stripe).**
- [ ] 9. **Stripe variables on Production only:** `STRIPE_SECRET_KEY` (live restricted), `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (`pk_live_`), `STRIPE_WEBHOOK_SECRET` (the live endpoint's), `STRIPE_TAX_PICKUP_LOCATION` (live). `NEXTAUTH_URL` is already set (step 3). `PAY_LINK_BASE` stays unset until 4C step 4b. No other environment gets a live key, and no server on the production database that is not Production ever gets any Stripe key.
- [ ] 9a. **The live Shippo key, on Production only:** `SHIPPO_API_KEY` (`shippo_live_`, the one of 1B step 13). It rides in step 10's redeploy. From that redeploy Get label prices reads real rates and Buy label spends real money, on any paid order that ships and has its address as fields. No other environment gets a live Shippo key.
- [ ] 10. **Enable the live endpoint** (if made disabled) and **redeploy Production.**
- [ ] 11. **Read Settings, Payments:** Live mode; no line about a missing signing secret or publishable key; nothing under the tax switch; the tax switch ON (1C step 22).
- [ ] 12. **Firewall rate limits** (Dylan, Vercel dashboard), on two projects. The app's own limits are per server instance.
  - **On the SITE's project, for the checkout:** `/api/checkout`, `/api/checkout/*/shipping`, `/api/checkout/status/*` and `/api/checkout/purchase`. The site sees each visitor's own address, so a rule there slows the one who is hammering. (The routes answer 404 until the site's switch; the rules can go on now.)
  - **On admin's project, only what browsers call:** `/pay/*`, the subscribe endpoint (`/api/email-capture/public/*`), sign-in, and `/api/store/photo/*`. The photo route answers without any secret from admin's deploy on, so its rule goes on at the deploy (after step 7), not at this GO.
  - **None on admin's `/api/store/checkout*`, `/api/store/order/*`, `/api/store/catalog`, or `/api/stripe/webhook`.** Those routes see one caller, the site's server (the webhook: Stripe), so a rule by IP would count every customer as one and one busy minute would turn every customer away at checkout. The bearer secret and admin's own limit per customer guard them.
- [ ] 13. **No payment is taken on admin's `/pay`.** Decided 2026-12-21: a customer pays on `www.squarage.com` and never sees admin's address. The first real payment of an office order is taken on the website, after its switch (4C step 4b, section 5 step 1). **From this GO until 4C step 4b a pay link still reads `admin.squarage.com/pay/…` and would be paid there. Tell the other two users: do not send a customer a payment link until 4C step 4b is done.**

### B. Labs' code (can be done before the day, 1A step 9)

- [ ] 1. Merge labs' `storefront` into its production branch by the flow decided in 1A step 8, `LINKS_CHECKOUT` unset. `/orders` lists links as today and a link still pays through Shopify.

### C. The site

- [ ] 1. **The site's variables on Production:** `ADMIN_STORE_URL`, `ADMIN_STORE_SECRET`, and `ADMIN_PHOTO_ORIGIN` (the photo store's origin, set from the start: while `PHOTO_BACKUP` is on, a photo that is not in admin's backup goes out with the store's own address). `NEXT_PUBLIC_GA_MEASUREMENT_ID` not an empty string. Both Shopify variables kept. **What this changes in the Shopify build:** no page and no behaviour, but its image config gains the allowed image hosts these name (`ADMIN_STORE_URL` and `ADMIN_PHOTO_ORIGIN` are read whatever the mode). Harmless.
- [ ] 2. **The code by the site's ship flow:** `storefront` to `staging`, push, the green preview build, fast-forward `main`, push. With the switch unset this deploys today's site.
- [ ] 2a. **Admin, just before the GO: `STORE_SITE_URL` (`https://www.squarage.com`) on admin's Production, and a redeploy of admin.** This is the step that lets admin send order emails and show receipt links, so it comes here, as the last thing before the website's GO, and not at admin's deploy (4A step 3). It must be done before step 3: without it the website's checkout cannot start. Before it: Resend's click tracking and open tracking are off (2D step 4). After it an order's Receipt link card shows a link, and that link opens a page only once step 3 is done. **Tell the other two users first: do not press "Email the customer" or "Email the receipt", and leave the "Email the customer" switch off in the Shipped and Ready for pickup dialogs (it comes on by itself), until the website's switch is confirmed (step 4).** This redeploy changes what Instant Rollback reaches (section 6).
- [ ] **GO (website).**
- [ ] 3. **Set `NEXT_PUBLIC_CATALOG_SOURCE=admin` on Production and redeploy** without the build cache (the switch is inlined).
- [ ] 3a. **Discount codes, now (section 2D steps 5 and 6), before any customer is sent a code that does not work:** Resend's click tracking and open tracking still off for the sending domain (2D step 4, done before step 2a: look again); `DISCOUNT_CODES=stripe` on admin's Production and a redeploy of admin, then the Emails tab's Welcome sample read (2D step 5); the import of the codes already mailed, its dry run on Production first, the apply on Dylan's go (2D step 6). Until 2D step 5 is done a new subscriber is mailed a Shopify code, which the site's checkout no longer takes.
- [ ] 4. **Checks, from a phone and a laptop:** `/products` lists admin's products with photos (from admin's `/api/store/photo/…`); a product page's finish switching shows the right slideshow; add to cart; `/checkout` loads Stripe's fields; an address gives carrier prices (and Local delivery for one in range); a Texas address shows no tax; a pickup shows the studio's tax. Pay nothing yet. **The Meta browser pixel is off on every checkout and order page** (the site does this in admin mode): on `/checkout` the browser's network list shows no `fbevents.js` and no request to `facebook.com`.
- [ ] 4a. **The privacy policy's sentence on who receives delivery details, read with Thomas before the first label** (section 5 step 3). The policy says delivery details go only to the carrier or the local delivery team. From the first label the label service receives the recipient's name and street address too. Dylan and Thomas decide the words; the policy files are the site's (`public/policies/`). This is not an "After" item.
- [ ] 4b. **Admin: `PAY_LINK_BASE` (`https://www.squarage.com`) on admin's Production, and a redeploy of admin.** Only after step 4's checks. First look, signed out, on a phone: `https://www.squarage.com/pay/` followed by any 22 letters opens the website's own page saying the link cannot be paid (not the homepage, not `/products`). Then set it and redeploy. After it:
  - Settings, Payments shows no line about the pay link address.
  - An order's Payment link card reads `https://www.squarage.com/pay/…`. No link reads `admin.squarage.com`.
  - `https://admin.squarage.com/pay/` followed by any 22 letters lands on `https://www.squarage.com/pay/…`.
  - Links copied before this step still work: they redirect.
  - Tell the other two users: payment links can be sent again.
- [ ] 5. **Section 5's office order (step 1), then its website order**, paid with a real welcome code (2D step 7).

### D. Labs' switch

- [ ] 1. **Before:** every open link whose shipping is calculated needs "Ships like" picked again in `site` mode (a link without it answers `no_rates`). List the open links on labs' `/orders`; after the switch, open each and pick.
- [ ] **GO (links).**
- [ ] 2. **Set `LINKS_CHECKOUT=site` on labs' Production and redeploy.**
- [ ] 3. **Checks:** `/orders` shows no "No checkout" chips; a test link (smallest amount, Dylan as customer) opens on `www.squarage.com/custom/<token>` and Pay Now goes to `/checkout?link=…&option=…`. Section 5's link order.
- [ ] 4. **Old Shopify drafts, the same day, right after step 3's checks pass:** in `site` mode labs no longer polls Shopify and never deletes or changes a draft. A customer holding an old Shopify invoice address can still pay there unseen, at the old price. Close or delete **every** open draft order in Shopify by hand, and **write down which links had one** (in the operator's own notes, by the link's name in labs, never here). The note is what a rollback of this switch needs (section 6).
- [ ] 5. **A rule for links from this day on.** A link whose order was cancelled cannot be paid again. Make a new link. Labs still shows such a link as open, and the website's checkout says it has been paid.

---

## 5. The first real order

Dylan as the customer, a real card, the smallest product, delivery chosen so a label can be bought. Stop at the first step that is wrong.

- [ ] 1. **An office order, paid on the website** (after 4C step 4b; an order typed by hand for the smallest real amount, delivery Shipping with a typed amount): Get payment link. It reads `https://www.squarage.com/pay/…`. Open it on a phone: the website's page, the order's lines, the typed delivery amount, no cart, no Deliver / Pick up choice, no discount box. Type the email and the address, pay by card. The done page says the order is confirmed (or that the payment is being confirmed, then confirmed by itself) and `/order/<token>` is its receipt. Nowhere on the way does the address bar or a link say `admin.squarage.com`. Stripe's Dashboard: the session complete, the endpoint's deliveries 2xx. Admin: **the same order**, paid by Stripe today, no second order, the address filled in; build tasks on the Schedule. **The confirmation email** arrives once at the email typed on the page (not at the one typed on the order, if they differ), and its link opens `/order/<token>`; the Emails tab says Sent. If Apple Pay shows, try it on a second small order. **This is this page's first payment against real Stripe** (nothing in the build called Stripe): if the card fields do not load or Pay stays off, unset `PAY_LINK_BASE` (section 6) and the link is admin's own `/pay` again.
- [ ] 2. **A website cart, paid with a welcome code** (2D step 7: first subscribe in the popup with an address that has never subscribed, open the welcome email, look for a `WELCOME10-` code in it, and follow its link): the smallest product, Deliver, Dylan's address. At `/checkout`: the code and 10% off the items, carrier prices, Stripe's tax, Pay. Then:
  - **Session:** complete in the Dashboard; amount = subtotal - discount + chosen shipping + tax. The discount is 10% of the items and nothing off shipping (without a code it is 0, and the amount is subtotal + chosen shipping + tax).
  - **The code:** inactive in the Dashboard within a minute (admin switches its own code off); no to-do "A discount code could not be switched off…".
  - **Webhook:** deliveries 2xx; Settings, Payments: "Stripe last wrote" just now, no wrong-mode count.
  - **Order in admin:** a new number, Came from: Website, its lines, shipping with the offer's label, Stripe's shipping and tax on the Money card, the Receipt card's "Discount (CODE)" row with the total after it, no task from the checks. Any such task: stop.
  - **The done page:** the order number; the cart emptied.
  - **Confirmation email:** arrives once, the wordmark shows, the link opens `/order/<token>`. The Emails tab: Sent, not "Held". It is sent from `after()` in the webhook's function, whose limit is now 60 s: this is its first run on Vercel.
  - **Order page** (`/order/<token>`): lines, totals, the tracker at Order placed; no address, no name.
  - **Meta and GA:** one Purchase (section 7).
  - **Store health:** `check-store-health.ts --production` (as in section 3 step 6): every count 0, exit 0.
- [ ] 3. **Label:** on the order page, Get label prices, Buy label (real money). Print it. Shipping page: On their way. **Shipped email** arrives with tracking; `/order/<token>` says Shipped.
- [ ] 4. **Void the label** unless the parcel is really sent; Check refund later shows refunded.
- [ ] 5. **A custom link** (after 4D): Dylan's test link, Pay Now, pay. Admin: an order from the custom link; labs' `/orders` shows the option paid with the order's number. Confirmation email as above.
- [ ] 6. **A pickup** (if pickups are sold): the tax is the studio's rate.
- [ ] 7. **Refund each payment** in full in the Stripe Dashboard. Admin: the Money card says Refunded; `/order/<token>` says refunded. Finish or delete the build tasks. Mark the test orders cancelled (or leave them refunded) with a note that they were the go-live proof.
- [ ] 8. **The first days:** run `check-store-health.ts --production` each morning for a week. Exit 2 names what to look at: an order by its number, a checkout or a Stripe session by the last six characters of its id, with its day and amount (never a whole id: a checkout's id is its holder's bearer). A "Checkout Stripe never reported on" is found in the Dashboard's Payments list by that day and amount (an amount "before shipping and tax" is the cart's subtotal: the customer never reached a price); a paid one: resend its event from Workbench, Events. A waiting or failed email is sent from the Emails tab.

---

## 6. Undo, per step

**What Vercel's Instant Rollback gives on this plan** (https://vercel.com/docs/instant-rollback; confirm each project's plan when 1B step 16 is done). On Hobby it reaches **only the production deployment just before the current one**. So the first redeploy after a merge (new variables, a hotfix) puts the old code out of its reach, and the undo is then a revert, a push and a build. And **after any Instant Rollback, Vercel stops giving the production domain to new builds**: a fix that is pushed builds and does not go live until a deployment is promoted by hand. A rollback changes no variable: a switch that is a variable stays as it is set.

**The order of an undo is the order of the switch backwards:** labs' switch, the pay link base, the site's switch (with the discount codes and the site's address on admin), the Stripe keys, admin's code.

| Step | Undo | What stays, and why it is harmless |
|---|---|---|
| Migrations (3.5) | nothing to undo for the live code: additive, and the old code ignores the new columns and tables. A disaster only: restore from `before-storefront-<date>` on Dylan's word (rolls back every table, labs' and every order since) | the new tables and columns |
| Shipping set-up copy (3.7) | per product, the Shipping card on Production (change, or Start over); Settings' Local delivery and Handling cards. It only filled what was empty, so nothing of the owner's was written over | none |
| Photo option values (3.7, 3.8) | the Photos dialog shows them; a wrong one is changed there. Nothing old reads the column | none |
| Steps backfill (3.9) | none needed: read by nobody old | steps, tokens, project names |
| Admin deploy (4A.5) | **Only after the site's switch and labs' switch are both unset** (the site in admin mode, and a link paid on the site, need this admin). **Before the first redeploy of admin:** Vercel Instant Rollback to the old admin; then the revert on `main` (below), push, wait for the build, and **Promote that build by hand** (after a rollback Vercel stops giving the production domain to new builds). **After any redeploy** (4A step 10 with the Stripe keys, 4C step 2a, 2D step 5, a hotfix): Instant Rollback no longer reaches the old admin, so the revert on `main`, push, and wait for the build. **The revert: first revert every commit made on `main` after the merge, newest first, then the merge** (`git revert -m 1 <merge>`). A hotfix that changed a file the merge added makes the merge's revert stop on a conflict, with the live admin still on the new code | website orders stay in `orders`; the new tables are read by nobody old |
| The site's address on admin (4C.2a) | remove `STORE_SITE_URL` from admin's Production and redeploy: no order email is built and no receipt link shows, as before the step | emails already sent keep their link; it opens only while the site is in admin mode |
| The pay link base (4C.4b) | remove `PAY_LINK_BASE` from admin's Production and redeploy: a pay link reads admin's own `/pay/…` again and is paid there (Stripe's embedded form), as before the step. Register `admin.squarage.com` as a payment method domain if wallets are wanted there (1B step 12). **Before the site's switch is undone (4C.3), undo this first**: with the base set and the site in Shopify mode, every pay link lands on a page that does not exist | links already sent that read `www.squarage.com/pay/…` open nothing until the base is set again: send those customers the link again. An order's open session made on the website is closed and replaced when admin's page is opened |
| Stripe keys (4A.9) | remove `STRIPE_SECRET_KEY` (or all five) from Production, redeploy: payments off, the website's checkout answers `retry`. Disable the live endpoint | money taken: refund it in Stripe. An event that never reached admin can be resent from the Dashboard once the endpoint is back |
| The live Shippo key (4A.9a) | **first void any label bought and not used** (Void label on the order page needs the key; or void it in Shippo's own dashboard): a label already bought stays live and paid for. Then remove `SHIPPO_API_KEY` from Production and redeploy: Get label prices says "Shippo is not set up yet." and no label can be bought | a label that was used stays paid for; its tracking stays on the order. Tracking can still be typed by hand |
| Site switch (4C.3) | **The pay link base first (4C.4b, the row above), and labs' switch first, or in the same minute** (the row below): a link that pays on the site lands on `/products` while the site is in Shopify mode. Then **unset `NEXT_PUBLIC_CATALOG_SOURCE` AND roll back**: Instant Rollback to the deployment before the switch is the fast part, and the variable must be unset as well, or the next build turns admin mode back on unannounced. After a rollback Vercel stops giving the production domain to new builds: **promote the next build by hand**. Without the rollback: unset the variable and redeploy. Shopify still holds the products and checkout. Undo the discount codes with it (the row below), **and take `STORE_SITE_URL` off admin again (its row above)**: with the site back in Shopify mode an order email's link opens nothing | carts in browsers hold admin's variant ids: their Shopify cart starts empty. Orders paid on the site stay in admin |
| Site code (4C.2) | Instant Rollback, or revert on `main`. After a rollback, promote the revert's build by hand | none |
| Labs switch (4D.2) | unset `LINKS_CHECKOUT`, redeploy: links go back to their Shopify checkouts. **Before any customer is sent to a link again:** links made in `site` mode have no Shopify draft and need Rebuild checkout; and **every open link that was edited, re-priced or revoked while labs was in `site` mode is saved again in Shopify mode (an edit makes its draft match) or revoked and made again.** Its old draft still holds the old price, shipping and design, and labs shows nothing wrong on it. The note of 4D step 4 says which links had a draft | a link paid on the site stays paid |
| Labs code (4B) | Instant Rollback, or revert. After a rollback, promote the revert's build by hand | `ships_like_variant_id` values stay, unread in Shopify mode |
| Discount codes (2D step 5) | unset `DISCOUNT_CODES` on admin's Production and redeploy: new subscribers get Shopify codes again. **With the site's switch still on, those do not work in its checkout**: undo this only together with the site's switch (4C.3) | codes made in Stripe, the imported ones too, stay and work in Stripe's checkout until used or expired; `0007` stays (additive) |
| `PHOTO_BACKUP` removal (section 7) | set it back to `on`, redeploy | none |

---

## 7. After

- [ ] 1. **Shopify, not on the day.** Keep the store, its products and checkout until the site has run on admin for some weeks with no rollback (it is the undo). Then, on Dylan's word: pause the online store's checkout or the plan; delete labs' remaining drafts; remove the Shopify variables from the site, labs and admin (once discount codes no longer use them).
- [ ] 2. **Meta, Purchase in Test Events.** Set `META_TEST_EVENT_CODE` on the site's Production, pay one order (or replay the proof's purchase), read Events Manager's Test Events: one Purchase, value right. In admin mode it is the site's server that sends it (the browser sends GA's only). Remove the variable and redeploy. **Automatic advanced matching stays a later decision, and it no longer blocks the switch:** it is a setting in Meta's Events Manager that lets the browser pixel read the fields of the page it is on (email, phone, name, city, ZIP). In admin mode the site keeps the Meta browser pixel off every checkout and order page, so the pixel is never on a page that holds those fields, whatever the setting says. Decide it when someone wants it for the other pages.
- [ ] 3. **Rotate the Meta CAPI token** (it was printed once into a local terminal): new token, set on the site, redeploy, revoke the old. Best before the day (1B step 17).
- [ ] 4. **The old Shippo key** revoked (1B step 13); the local key file outside the repos updated.
- [ ] 5. **Test and proof rows.** On Production: the go-live proof orders, their projects and build tasks; any test link in labs (revoke). On the copy: the old `no_order` events, paid checkouts with no order, checkouts still `open` (`check-store-health.ts` on the copy lists them by the ends of their ids, day and amount). Never deleted by name: by order number or id, reviewed by Dylan.
- [ ] 6. **Photo store back** (about 2027-01-13): products skill, "Going back": remove `PHOTO_BACKUP` from admin's Production and Preview, check the site's `ADMIN_PHOTO_ORIGIN` is the store's origin (set since 4C step 1), check the feed's photos load on the site and uploads work in admin.
- [ ] 7. **The Neon snapshot** `before-storefront-<date>` is deleted only on Dylan's word.
- [ ] 8. **Policies wording:** the site's `public/policies/*.md` still name Shopify; a pass with Dylan and Thomas. The sentence on who receives delivery details is not left for this pass: it is read before the first label (4C step 4a).

---

## 8. What is still open

Most important first. Closed on `storefront-golive` (2026-12-20): the photo route's tracing (traced and named, 4A step 7 looks once), a way to carry the shipping set-up (3.7), an on-demand check for money with no order and mail never sent (3.6, 5.8), the function limits of the routes that call Stripe, Shippo or Resend, a subscriber matched without case, the mail variable's name in the design.

1. **No product has shipping, on Production or on the copy.** Every cart is `no_rates` until 1C step 21 is done one way or the other, and Ships from is typed on Production.
2. **Admin's branches are joined: one branch, `storefront`** (1A step 1). What is left is the check that `main` is in it (1A step 2) and its three checks (1A step 3).
3. **Discount codes are joined (2D) and wait for the day**: the live coupon (2D step 2), the key's two permissions (1B step 10), Resend's click and open tracking off before the first order email (2D step 4), then at the site's switch the setting and the import (4C step 3a). A restricted key's two permissions are not run against Stripe anywhere (the sandbox's key is a plain secret key): the first welcome code on Production proves them (2D step 7). There is no $0 order path, by a written rule (1B step 20): such a payment is recorded `unreadable` with a to-do.
4. **Apple Pay and Google Pay are unproven anywhere**; the website's domain must be registered, and admin's only while its own `/pay` is in use (1B step 12).
4a. **An office order paid on the website is unproven against real Stripe** (built 2026-12-21 against a stand-in only): the session's shape differs from a link's in that it leaves no payment method out (bank debit, as `/pay`), carries the typed tax as a line with the tax switch off, and lasts 23 hours. Section 5 step 1 is its first real payment. Bank debit in the site's card fields is unproven too (1B, Payment methods).
5. **Old open links cannot be paid after labs' switch** until "Ships like" is picked again (4D step 1); old Shopify drafts stay payable in Shopify unseen until they are closed, the same day (4D step 4). A link whose order was cancelled cannot be paid again. Make a new link (4D step 5).
6. **Labs' ship flow** is not written (1A step 8).
7. **Rate limits are per server instance**; the firewall rules (4A step 12) are the only real limit: on the site's project for the checkout, on admin for what browsers call, and none on the routes only the site's server calls (a rule by IP there would count every customer as one).
8. **Shippo's tracking webhook is not built** (Refresh tracking and Mark delivered by hand), and no address validation at checkout: a street that does not exist is priced, and USPS refuses its label only at purchase.
9. **No scheduled sweep.** `check-store-health.ts` answers on demand; a daily run that sends waiting mail by itself is not built (emails skill, "A daily sweep").
10. **Not proven against real Stripe** (payments skill, "Still owed against real Stripe"): the three fixes of proof 4, a registered endpoint's retries, the restricted key's permissions, Stripe Tax on a refund, the delivery charge's two tax codes on an embedded or elements session (a carrier's charge at cost exempt in California, local delivery taxed). Section 5 covers some.
11. **A Stripe key on a server with the production database** is refused by nothing (the mode guard keys on the server's own environment, `VERCEL_ENV` and `NODE_ENV` both `production`, never on the database): a rule for people (4A step 9). What code does refuse: a live key anywhere but Production, and a test key on Production.
12. **The integration label** on embedded sessions is still `hosted_web_0001`; cosmetic, Dylan's call.
13. **Policies still say Shopify** (section 7 step 8). The privacy policy's sentence on who receives delivery details is read before the first label (4C step 4a).
14. **Shippo's rates can come and go.** On Shippo's test key, UPS rates came and went (4 of 12 quotes for two boxes had none). Admin now asks twice. Watch the first week's 'no rates' log lines on Production. They start "Shipping rates: nothing to offer" and hold counts only. The last live look priced 20 of 20 two-box quotes with no 'nothing to offer' line, so the second try has not yet been seen to act on real Shippo.
15. **A reload on Pick up can lose the name and phone.** A reload of a Pick up checkout keeps the choice, the discount and the email. The name and phone come back only if admin already holds them (they reach admin with a start call, not as they are typed), so a customer who typed them after choosing Pick up types them again. Seen in the last live look, 2026-12-21.
