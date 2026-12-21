# New admin: design

Date: 2026-12-06. Decided with Dylan in a brainstorming session; lines marked **(Claude's call)** were filled in by Claude and are his to overrule.

## Intent and why

`admin.squarage.com` is the office of Squarage: a furniture studio of three people. The current admin (this repo, about 30,000 lines) works but nobody wants to use it. Every card was built on its own, so nothing matches. The to-do list feels like a spreadsheet: too many colours, categories and fields, done tasks mixed with open ones, and no link to anything else. The sales tracker needs every sale typed in by hand (22 sales in two years; after a gap of most of 2026 it was patched and picked up again in the first week of December, with two orders in progress right now), and its product list is 13 hand-typed rows connected to nothing.

The new admin replaces it from scratch. The point is a system whose parts know about each other: a sale arrives on its own, becomes an order with a due date, and puts a build task on someone's list; a pop-up is a project with its own to-dos, links, notes and calendar date. It looks and feels like Squarage Labs (`~/code/labs`, `labs.squarage.com`), which Dylan considers clean and unified.

It is also where Squarage leaves Shopify. Shopify costs about $40 to $60 a month and is only used to take card payments and hold the product catalog. Stripe takes the same cut per sale with no monthly fee. Admin becomes the home of the product list and the orders, and Stripe is the payment layer under it.

## Who uses it

- **Dylan**: designer and maker. Uses everything. Also the only user of labs.
- **Thomas**: co-founder. Finances and taxes. Is managed by a to-do list with deadlines.
- **Mateo**: graphics. Checks the calendar and the to-do list for when deliverables are due.
- A fourth account exists and is unused.

Desktop only. Nobody uses admin on a phone.

## Goals

1. One kit of parts (card, list, fields, dialog) that every tool is assembled from, so everything matches and nothing is rebuilt per page.
2. Work organised in projects, with tasks that have one owner and one due date.
3. Orders that arrive without typing: from Stripe, and from labs' paid customer links.
4. A schedule of what has to be made, when it was bought and when it is due (one month after payment).
5. A product list built on labs' designs, with names, prices and photos, ready for the website to read in place of Shopify.
6. Stripe built in and proven in test mode.
7. The old admin's useful data carried over; rolling back to the old admin stays easy.

## Non-goals

- A phone layout, a PWA, push notifications.
- The email campaign system (templates, campaigns, queue). Dead.
- Any change to labs or to the website. Those are the next two projects (see Later).
- Stock counts.
- Text-message notifications. Noted as a later idea.

## Anti-goals (it has failed if)

- A page styles its own card or grid, and the tools drift apart again.
- Tasks grow back categories, colours, priorities and statuses.
- Anything on the money side has to be typed in twice.
- The rebuild damages labs' data or the live admin's data.

## Constraints

- **The database is shared.** One Neon Postgres serves admin and labs. This repo owns the schema; labs mirrors it in `src/lib/db/schema.ts`. Labs' tables (`shared_designs`, `labs_designs`, `labs_settings`, `labs_nests`, `labs_toolpaths`, `labs_toolpath_gcode`) and `users` must survive untouched.
- **One login.** Both sites use NextAuth v4, credentials, JWT sessions, the same `users` table and the same `NEXTAUTH_SECRET`. Keep all of that.
- **The old admin stays live** on `main` until Dylan says swap. Schema changes that labs work needs keep landing on `main` meanwhile; `rebuild` must merge them in.
- **No labs changes.** Whatever admin needs from labs it reads from the shared database or from labs' files on disk at build time.
- **The website depends on one admin endpoint**: `POST /api/email-capture/public/subscribe` (the welcome-code popup; `~/code/squarage/lib/emailCapture.ts`). Its address, request and response must not change.
- **Environment variables carry over** as they are.

## Approaches

1. **Two sites, one database (picked).** Labs stays the design hub; admin is the office. Labs owns what a thing is and how it is made. Admin owns what is for sale, who bought it, what is due and the money. The shared database is where they meet. Cost: labs' look is copied into admin and has to be kept in step, the way files are already copied between labs and the website.
2. **One site with two front doors.** One app; each web address opens its side. No copied kit, but every office fix would deploy together with labs' in-progress CNC work, and it is the cluttered direction Dylan wants to leave.
3. **One repository, two apps, a shared kit package.** Tidy, but restructuring labs while it carries unmerged work is not worth it now.

Dylan picked 1: the audiences do not overlap (Thomas and Mateo never touch a design tool), labs ships G-code and should not share a deploy with the money side, and the old admin failed from not being wired to data, not from being separate.

## The stack **(Claude's call: match labs so its parts copy over unchanged)**

Next.js 15 (App Router), React 19, TypeScript strict, Tailwind CSS v4 with the theme in `globals.css` (labs' `@theme` block), Drizzle ORM on Neon, NextAuth v4, zod. Reads happen in server components; writes are server actions. No per-tool client stores and no hand-written CRUD API routes; route handlers exist only for what the outside world calls (the Stripe webhook, the pay link, email capture). Stripe's Node SDK. Vercel Blob for product photos. Resend for the one welcome email. Fonts: Neue Haas Grotesk from labs' `public/fonts`.

## The kit

Built first, before any tool. Lives in one folder (`src/kit`). Parts: Card, PageHeader, Tabs, List (columns, groups, a check column, row click, empty state), Button, TextField, DateField, MoneyField, Select, Segmented, Toggle, Pill, PersonChip, Dialog, Stat, Toast.

- Copy from labs' `src/components/shared` where a part exists there (Modal, Segmented, TextField, Toggle, Popover, `pill.ts`, SectionLabel) and record which files were copied, so they can be re-copied when labs changes them.
- The look is labs': cream page (`#fffaf4`), white cards with `rounded-2xl`, a thin gray border and a soft shadow, plain type, green only as an accent (buttons, checks). No green page background, no black rules, no boxed labels.
- A `/kit` page shows every part in every state. It is the reference and the first thing Dylan reviews.
- **The rule:** code outside the kit only assembles kit parts and lays them out. It never defines a card, a table, a field or a colour of its own. The build must include an automated check for this, and review enforces it.

Every tool has the same shape: its tables and queries, its actions, its full page, and (where it has one) its Home card. The card and the page render the same List.

## Pages

Navigation: **Home · Projects · Calendar · Orders · Products · Expenses**. Settings sits in the account menu. **(Claude's call: six items; the to-do list lives on Home and inside projects, and the schedule is a tab of Orders, to keep the bar short.)**

### Tasks and projects

- A **task** has a title, one owner (a user, or nobody), one due date (or none), notes, and optionally a project. Nothing else: no category, colour, priority or status.
- A task can **repeat** (weekly, monthly, quarterly, yearly); completing it creates the next one. **(Claude's call: Thomas's tax deadlines recur.)**
- Completing a task removes it from the list. A "Done" view shows completed tasks, newest first, and can un-complete one.
- The list is grouped by time: Overdue, Today, This week, Later, No date. A switch shows Mine or Everyone. Adding a task is one line and Enter.
- A **project** is something being worked toward (a pop-up, a product launch). Its page shows its to-dos, its links (label + address), its notes (one free-text field) and its calendar events. A project is open or done.
- The Projects page lists open projects with their next date and how many tasks are left.

```
Holiday pop-up                               Sat Dec 19 · on the calendar

To-do                              Links                  Notes
○ Print price cards  Mateo  Dec 13   Venue contract         Load-in is 8am.
○ Finish two chairs  Dylan  Dec 16   Booth layout
○ Card reader        Thomas Dec 18
Done (3) ›
```

### Calendar

Month and week views. An event has a title, start, end, all-day, location, notes, a repeat rule and optionally a project. The calendar shows events and task due dates together. Opening an event that belongs to a project shows that project's open tasks. No colour types. **(Claude's call.)**

### Home

Cards, all from the kit: My to-do (the largest), This week (calendar), To build (the next orders due), Sales this month, Quick links, Notes. Quick links and notes keep working as today (the existing `quick_links` and `notes` tables, unchanged).

```
Home · My to-do                                    Mine | Everyone
Overdue
  ○ File Q3 sales tax                Oct 31
This week
  ○ Build Tall Standard, walnut      Dec 12    Order · Sarah K.
  ○ Print price cards                Dec 13    Holiday pop-up
```

### Products

The product manager: a grid of products with their lead photo, price and whether they are on the website.

- **Add product** lists labs' designs: the built-in presets and the saved designs. Pick one, then give the product its customer-facing name, its collection, a description, its options and prices, its photos, and switch "On the website" on or off.
- Labs' names stay technical ("Tall Standard"); the product's name is its own ("The Bookcase"). The product keeps the labs design's id and shows a link that opens it in labs.
- A product has **variants** (for example Finish: Walnut / Oak / Birch, or a chair's colour), each with its own price and shipping weight. Photos are ordered, can belong to one variant (a colour), and one can be marked as the dimensions drawing.
- Saved designs are read from `labs_designs` (not deleted). The presets live in labs' code (`~/code/labs/src/lib/presetDesigns.ts`), so a script in this repo reads that file and writes a small manifest (id, name, collection, variant, thumbnail) that admin ships with. Re-run it when labs gains a preset. **(Claude's call, forced by "no labs changes".)**
- A one-time import fills the list from the current Shopify catalog (14 products, 84 variants, 134 photos; the Storefront credentials are in `~/code/squarage/.env.local`), copying the photos into Vercel Blob. Matching each product to its labs design is done by hand afterwards.
- Nothing here talks to Stripe. Prices are sent to Stripe inline at checkout, so admin's list is the only catalog.

### Orders

One list for every sale, whatever its source: `stripe` (a website checkout, later), `custom_link` (a labs customer link), `manual` (typed in, the pipeline Dylan wants to exist regardless) and `legacy` (the old tracker's 22 sales).

- An order has a number, customer name and email, delivery (shipping, local delivery, pickup) and address, line items, subtotal, shipping, tax, total, whether it is paid and when, and a due date.
- A line item is a product and variant from the product list, or free text with a price (the only kind until Products exists).
- A manual order can be **marked paid by hand**, with the date and how it was paid (Shopify, cash, transfer). Until the website moves to Stripe, a Shopify website sale is entered this way. No Shopify order reader is built: Shopify is leaving, and at a few sales a year the code would be thrown away. **(Claude's call.)**
- **Due date** = the payment date plus the lead time (a setting, 30 days). Editable on the order.
- A paid order **gets a project of its own**, created by the system: the order page is a project page (to-dos, links, notes) with the customer, the items and the money on top. (Changed by the orders redesign, 2026-12-17: the order page shows no to-do list, links or notes, and no other page shows an order's links or notes. They stay saved. Its to-dos are on To-dos.) Each line item that has to be made gets one **build task**, due on the order's due date, owned by Dylan by default, linking to the design in labs when the product has one.
- A line item can be marked **from stock**, which skips its build task. **(Claude's call: Dylan mentioned stock once; there are no stock counts.)**
- **Schedule** tab: every item that has to be made, as rows ordered by due date: customer, item, bought on, due on, and a state (To build, Building, Ready, Delivered). Marking an item Ready completes its build task, and completing the task marks it Ready.
- **Numbers** tab: revenue by month and by collection, beside expenses by month. **(Claude's call: this is the one part of the old tracker Dylan liked.)**

### Stripe

- **Payment link on an order.** A manual order has a "Get payment link" button. The link is admin's own durable address (`/pay/<token>`, public, unguessable); opening it creates a fresh Stripe Checkout session for the order's lines and shipping and redirects there. Stripe's own sessions expire within a day, and customers pay invoices days later, so the durable link is ours. (The builder should confirm session expiry against Stripe's current docs.) This replaces labs' materials invoices.
- **The webhook** (`/api/stripe/webhook`) verifies Stripe's signature and handles a completed checkout (and the later success of a bank transfer): it marks the order paid, sets the payment and due dates, and creates the project and build tasks. A refund marks the order refunded. Every event id is recorded so a repeated delivery does nothing.
- Card data never touches admin: payment happens on Stripe's hosted page.
- Settings: lead time; Stripe Tax on or off **(Claude's call: on; 0.5% per order where Squarage is registered)**; offer bank transfer on payment links **(Claude's call: on; 0.8% capped at $5, against about 2.9% for cards)**.
- Built and proven with Stripe's test keys. Live keys are a separate, deliberate step with Dylan.
- Write the "paid session becomes an order" step as one function. The website project will later add a second way in (a cart checkout that has no order yet).

### Labs' customer links, read only

Until labs changes, labs keeps creating customer links paid through Shopify. Orders shows them in a "Custom links" section read from `shared_designs` (grouped by `token`: customer, options, price, open / paid / revoked) with a link to labs' orders page. When a link's row is `paid` and no order carries its token, admin creates the order (`custom_link`), with its due date, project and build task, exactly as for a Stripe payment. Admin never writes to `shared_designs`. How fresh "paid" is depends on labs, which checks Shopify; that is accepted for now. **(Claude's call.)**

### Expenses

The existing `expenses`, `expense_categories` and `expense_paid_by` tables, unchanged, on the new kit: a list (date, name, vendor, category, paid by, cost), add and edit, filter by month and year, totals. Dylan will mostly add expenses by asking Claude to read a card statement, so include a script that takes rows as JSON, shows what it would add, and adds them only when told to.

### Roles and settings

Two roles, as today's `users.role` values: `admin` sees everything; `creator` sees Home (without the money cards), Projects and Calendar. Enforced on the server in one place. The old per-permission table is not used. Settings: users (add, role, reset password), change own password, lead time, the Stripe switches. **(Claude's call.)**

### The email capture endpoint

Keep `POST /api/email-capture/public/subscribe` with the same request, response, API key and allowed origins: it saves the subscriber to the existing `email_subscribers` table, creates the 10% welcome code, and sends the one welcome email through Resend directly. Until the website leaves Shopify the code is still created in Shopify (the existing `discountCodeBasicCreate` call); the website project swaps it for a Stripe promotion code. Nothing else of the email system is rebuilt.

## Data

- **Only additive changes.** New tables sit beside the old ones under new names (the old tracker's `products`, `sales`, `todos`, `calendar_events` and friends stay as they are). Tables whose shape does not change are used in place: `users`, `notes`, `quick_links`, `expenses` and its two lookups, `email_subscribers`.
- **Migrations are SQL files in the repo, applied deliberately.** `drizzle-kit push` is never used and its script is removed: it deletes tables it does not know. The schema file keeps declaring every table in the database, labs' included, because this repo stays the schema's owner.
- **Carried over by scripts** (safe to run twice, showing what they would do first): open and done to-dos become tasks (owner matched by name, subtasks folded into the notes as lines, categories and priorities dropped); calendar events become events; the old tracker's sales become `legacy` orders (fulfilled becomes Delivered, dead becomes cancelled, and the ones not started or in progress stay open: they get a due date of their placement date plus the lead time, a project and a build task like any paid order, and their sale subtasks become tasks in that project).
- **Old tables are dropped only on Dylan's explicit word**, after the old admin is retired.
- New tables, roughly: projects, project links, tasks, events, catalog products, catalog variants, catalog photos, orders, order items, recorded Stripe events, settings. Exact columns are the builder's.

## Safety and rollback

- Work happens in the folder `~/code/admin_rebuild`, a second checkout of this repo on the branch `rebuild`. `~/code/admin_squarage` stays on `main` for the live admin and labs' schema changes.
- Development and previews run against a **copy** of the database (a Neon branch), never production. Production is migrated only at a checkpoint, with Dylan's go, after a Neon snapshot.
- The branch has its own private Vercel preview address. That is where Dylan looks at each stage.
- Before the swap, `main` is tagged. The swap is `rebuild` merged into `main`. Undoing it is Vercel's rollback to the previous deployment, then reverting the merge. Because the data changes are additive, the old admin still runs on the same database.

## Stages

Each stage ends at a checkpoint: Dylan and Claude look at the preview together, and the next stage starts after that conversation.

1. **Foundation and kit.** The new skeleton, login, the shell and navigation, the kit and its `/kit` page. *Checkpoint: the look is decided here.*
2. **Office tools.** Tasks, projects, calendar, Home, quick links, notes, expenses, settings, the email capture endpoint, and the carried-over to-dos and events. *Checkpoint.*
3. **Orders and Schedule.** Orders typed in by hand with free-text items and mark-paid, due dates, order projects and build tasks, the Schedule tab, Numbers, and the old tracker's sales carried over. *Checkpoint; then the swap, so the whole studio moves over at once.* **(Claude's call, see below.)**
4. **Products.** The product manager, the labs design picker, the Shopify import; order items can now pick a product. *Checkpoint.*
5. **Stripe.** Payment links, the webhook, the settings, all in test mode; labs' customer links read in. *Checkpoint.*

**Why the swap waits for stage 3.** The old sales tracker is in use: two orders are in progress as of 2026-12-06. Swapping before the new admin has Orders would leave them nowhere to be seen. Swapping after stage 3 means the old admin is retired in one move and nothing runs in parallel. The cost is that Thomas and Mateo wait one stage longer for the new to-do list. The alternatives were to swap after stage 2 and keep the old admin at a second address for sales, or to hold the swap until everything is done.

## How the work is run

Dylan's instruction: once the plan is approved, the main Claude session writes no code. It delegates to subagents, reviews their work, and brings questions back to him. The kit and foundation are one piece of work that everything depends on; after it, the tools can be built in parallel, one agent per tool, each limited to the kit, each reviewed. The repo follows labs' documentation habit: a short `CLAUDE.md`, and one skill per feature under `.claude/skills/`.

## Later (not this project)

1. **The website** (`~/code/squarage`): read products from admin, a cart that checks out through Stripe (shipping rates and tax to be designed there), the customer link's Pay button on Stripe, the welcome code as a Stripe promotion code.
2. **Labs**: starting a quote from the Design page, handing customer links to admin's Orders, the schedule shared with labs' production pages, Custom Orders leaving labs' navigation.
3. **Cancel Shopify**, only after both: labs' customer links create Shopify orders until labs changes.
4. Text-message notifications for due tasks and calendar changes.

## Needed from Dylan

- A Stripe account and its test keys, before stage 5.
- A copy of the database to build against (a Neon branch), before stage 1; and a Vercel Blob store on the admin project, before stage 4. Claude will ask for access or walk him through it.
- His eyes at each checkpoint.

## Left to the builder

File layout inside the rules above; exact table columns and indexes; how the kit rule is checked automatically; the chart on Numbers; whether lists reorder by drag anywhere; test tooling (labs' habit is a `scripts/verify-*.ts` per feature, plus Playwright for flows).
