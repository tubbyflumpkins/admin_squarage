# The swap: checklist

The swap is the day `admin.squarage.com` stops being the old admin and becomes this one. It happens after stage 3, on Dylan's word, and not before. This file is the list of what has to be true first, what is done on the day, and how to undo it. Keep it current: a task that learns something the swap needs adds a line here.

No secrets, connection strings, database ids, hosts or email addresses go in this file. Values live in Vercel and in the operator's own notes.

## Before the day

- [ ] Stage 3 is built, reviewed and looked at by Dylan on `http://127.0.0.1:3100`.
- [ ] Dylan has answered the open checkpoint questions (stage 2 and stage 3 lists).
- [ ] Ask Dylan who builds. Give that first name to the sales carry-over with `--owner`.
- [ ] **Rehearsal.** On a throwaway Neon branch of production: `migrate` (every file: three now, `0001_office_tools.sql`, `0002_orders.sql`, `0003_catalog.sql`), then the three carry-overs (`scripts/carry-over-todos.ts`, `scripts/carry-over-events.ts`, `scripts/carry-over-sales.ts`), each as a dry run and then applied to that branch, then the Shopify import (`scripts/import-shopify.ts`) as a dry run on that branch, and applied there only once the photo store exists (it puts the same files at the same pathnames production's run will). Totals read to Dylan. The branch is deleted afterwards. The steps and their commands are in `.claude/skills/carry-over/SKILL.md` ("Against production, at the swap", and "The rehearsal" under it) and, for the import, `.claude/skills/products/SKILL.md` ("The Shopify import"). Its sales runs need the first name from the line above. Rehearsed on 2026-12-10 at `69d95c8`, before the catalog: the two migration files of then applied; 68 to-dos, 9 events and 22 sales (20 orders, $9,270 of revenue) carried, the same as on the copy; a second run added nothing. Rehearse again with all three files and the import, and again if the scripts or the old tables change before the day.
- [ ] `main` has no commits that `rebuild` lacks (`git log rebuild..main` is empty), or they are merged into `rebuild` and the checks pass again.
- [ ] **Production environment variables** exist on the Vercel project for Production. They carry over from the old admin and must not be lost in the move: `DATABASE_URL`, `NEXTAUTH_SECRET`, `NEXTAUTH_URL`, `EMAIL_CAPTURE_API_KEY`, `ALLOWED_ORIGINS`, `SHOPIFY_SHOP_DOMAIN`, `SHOPIFY_ADMIN_ACCESS_TOKEN`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `RESEND_REPLY_TO`. `ALLOWED_ORIGINS` must list the website's `www` origin: the new code has no built-in default, and without it the website's welcome popup fails.
- [ ] **The photo store's token** (`BLOB_READ_WRITE_TOKEN`, the public Vercel Blob store's read-write token) is set on Production and Preview in Vercel, and on this machine in `.env.local`. Without it a product's Photos card says "Photo storage is not connected yet." and nothing uploads. Check once on the live site that one small photo uploads and shows. Nothing in admin ever deletes a file from the store.
- [ ] **The photo store's host** (`NEXT_PUBLIC_PHOTO_HOST`, the store's public host name with no scheme, as a stored photo's address shows it) is set on Production and Preview in Vercel before the build (it is read at build time), and on this machine in `.env.local`. Without it photos still show, but at full size (up to 4.8 MB each) instead of through the image optimizer. Check once on the live site that the Products grid's images load from `/_next/image`.
- [ ] **While the photo store is blocked** (2026-12, about 30 days): Production and the `rebuild` Preview need `PHOTO_BACKUP=on` in Vercel, so the imported photos show from the repo backup and uploads are paused. Remove it once the store is back (the products skill's "The repo backup").
- [ ] **Vercel firewall rules** (Dylan's call, made in the dashboard or with `vercel firewall`): a rate limit on `POST /api/email-capture/public/subscribe`, and a rate limit on sign-in attempts (`POST /api/auth/callback/credentials`). The app's own limit on the subscribe endpoint is per server instance, which is weak on Vercel.
- [ ] The branch-scoped Preview key for the subscribe endpoint (added 2026-12-08 so the preview cannot mint real codes) is still in place, or the preview is gone.
- [ ] **Vercel firewall rules for the pay link** (Dylan's call): a rate limit on `/pay/*` (the app's own, 60 views and 5 Pays a minute per address, is per server instance). `NEXTAUTH_URL` must be the site's public address: Stripe sends the customer back to it.
- [ ] **No custom checkout domain at Stripe.** Pay sends a customer on only to `https://checkout.stripe.com` (`isCheckoutAddress`, `src/payments/checkout.ts`); with a custom domain turned on every Pay answers "try again". If one is ever wanted, that check must name it first.
- [ ] **`LABS_URL`** on Production (and Preview if wanted): labs' origin (its public address, no path). The Orders page's Customer links card shows Open labs (labs' `/orders`) only when it is set.
- [ ] **Stripe's keys, per environment** (Dylan's; the payments skill's "Going live" has the steps in order, parts A to D). Names only here, never values. `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` and `NEXTAUTH_URL` are set per Vercel environment: the sandbox's (test key, the preview endpoint's own secret) on Preview, the live ones on Production only. **Test keys never go on Production, which is not a test**: there a test event is recorded `test_in_production` and pays nothing. The payments are tested first, locally with the Stripe CLI on the database copy, and the preview's endpoint is checked after; Production takes the live key and the live endpoint together, as one deliberate step on Dylan's word, with one small real payment and its refund as the proof. In production nothing in code refuses a live key: this is a rule for people. Cards and ACH Direct Debit must both be switched on in the Stripe Dashboard (the sandbox's and the live one): the app only filters what is on there. No Stripe key is held on the dev machine or in the repo until Dylan makes them; never run `vercel link`, `vercel env pull` or `vercel integration add` here (they overwrite `.env.local`). Redeploy after changing any of these.
- [ ] **No firewall rate limit on `/api/stripe/webhook`.** The two public paths differ: `/pay/*` gets the rate limit above, but the webhook has no limit in the app on purpose (Stripe's retries must not be refused), and a firewall limit would refuse them too. Its gate is the signature. A preview behind Vercel deployment protection needs the protection-bypass query on the endpoint's address (the payments skill, "On a preview").
- [ ] **Stripe's webhook endpoint** (Dylan's, in the Stripe Dashboard, one for the sandbox and later one for live): the address `<site>/api/stripe/webhook`, **Snapshot** payload (not Thin: the handler reads the session from the event and never asks Stripe for it), API version `2026-11-18.endive`, and these six events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`. Its signing secret is `STRIPE_WEBHOOK_SECRET` on the Vercel environment it points at (the sandbox's on Preview, the live one on Production: each endpoint has its own). Without it every delivery answers 500 and Stripe retries. Check that a payment marks its order paid locally and on the preview with test keys (the payments skill, parts B and C); on Production the check is the one small real payment of part D, since a test payment there is recorded `test_in_production` and marks nothing. A live event reaching a server that is not Production, or a test event reaching Production, is recorded and changes no order: if Stripe's Dashboard shows them answered but nothing happened, look there first.
- [ ] Builds stay on webpack. `next.config.ts` patches the React that Next 15.5 bundles and refuses Turbopack. Do not change the build command on the day.

## The freeze

From the production dry run of the carry-over (the skill's step 4) until the swap is done, nobody uses the old admin's to-do list, calendar or sales tracker. A row added or edited there after the dry run is not what Dylan approved. Tell Thomas and Mateo the window before it starts. Keep it short: dry run, go, apply, swap, in one sitting.

## On the day

Steps 2 to 4 here are the nine numbered steps of the carry-over skill (`.claude/skills/carry-over/SKILL.md`, "Against production, at the swap"). Follow them there, in its order. Every command is written there and none is repeated here.

1. Tag `main` (the tag `admin-v1` already marks the old admin; add a dated tag if `main` has moved since).
2. The three labels and the Neon snapshot of production (a branch with no compute, named for the date): **the skill's steps 1 and 2**.
3. `migrate` against production, a dry run, its list read to Dylan, then the apply on his go: **the skill's step 3**.
   - **From here on, never run `npm run db:push` in `~/code/admin_squarage`, also after a rollback. It would offer to drop the new tables and everything in them.**
4. The three carry-overs against production (to-dos, events, then sales with `scripts/carry-over-sales.ts`), the dry runs, the labels compared, the totals read to Dylan, the applies on his go, then the checks: **the skill's steps 4 to 9**. The sales go in before any order is made by hand, so the old sales take the first order numbers.
5. Merge `rebuild` into `main` and push. Vercel deploys production.
6. Check, signed in as Dylan on `admin.squarage.com`: Home shows his to-dos, the calendar shows his events, Orders shows the carried sales, Expenses shows the books, the Schedule shows the two open items, their build tasks are on the builder's to-do, and Settings shows who build tasks go to. Then the website's welcome popup: one real sign-up from `www.squarage.com` returns a code.
7. Tell Thomas and Mateo it is live. Their passwords are unchanged. The freeze ends here.

## The Shopify import, after the swap

**Not part of the freeze.** Nothing on the day depends on the catalog, and the import fetches and puts 155 MB one photo at a time, where a CDN hiccup stops it (a second run picks up where it stopped). So it runs once the site is live and checked, or at any time after the migrate (step 3) and once the photo store's token is in `.env.local` and on Vercel. The commands are in `.claude/skills/products/SKILL.md` ("The Shopify import"); production's connection is the carry-over skill's (`npx neonctl@9.15.5`, pinned).

1. Read production's locale and confirm it is the builtin `C.UTF-8` the copy has: comparing option values without case (`sameValuesSql`, the database's `lower`) depends on it. On production's connection: `select datlocprovider, datcollate, datctype from pg_database where datname = current_database()`. Expect `b` (builtin) and `C.UTF-8`, `C.UTF-8`. Anything else: stop and tell Dylan before importing.
2. The dry run, its totals read to Dylan (14 products, 84 variants, 134 photos, 3 collections, 155.5 MB, as on the copy unless Shopify changed).
3. The apply on his word, then the dry run once more ("nothing left to add").

## Undo

- **The site:** Vercel's rollback to the previous production deployment, then revert the merge on `main`. The old admin runs on the same database because every change was additive.
- **The carried rows:** the statements under "Undoing a carry-over" in the carry-over skill. They delete only rows that carry a legacy id.
- **The imported products:** the statements under "Undo" in the products skill's "The Shopify import". They delete rows only; the photos stay in the store.
- **The new tables:** left in place. They are empty of anything the old admin reads. Dropping them, like dropping the old tables later, happens only on Dylan's explicit word.
- **From here on, never run `npm run db:push` in `~/code/admin_squarage`, also after a rollback. It would offer to drop the new tables and everything in them.**

## After

- The old tables (`todos`, `calendar_events`, `sales`, `products`, `collections` and friends) stay until Dylan says drop.
- Labs is untouched by the swap. A labs session is not ended by a password change made in admin (labs reads no cutoff); that is fixed when labs is next worked on.
- Shopify stays on. It leaves after the website and labs projects, not here.
