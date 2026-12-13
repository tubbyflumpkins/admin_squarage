# New Admin, Stage 4: Products — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the office its product list: a grid of products with photos, options and prices, each pointing at the labs design it is made from; the 14 Shopify products brought in with their 84 variants and 134 photos; and order items that can be picked from the list. Nothing here talks to Stripe, and the website keeps reading Shopify until its own project.

**Architecture:** As stages 2 and 3. Tables in `src/db/schema.ts` under `catalog_*` names (the old tracker owns `products` and `collections`), reads in `src/catalog/queries.ts`, writes as server actions in `src/catalog/actions.ts`, pages under `src/app/(office)/products/`. Every rule that decides something (a variant's title, a handle, which variant a photo belongs to, what the import makes of a Shopify product) is a pure function in `src/catalog/` with unit tests. Photos live in a public Vercel Blob store: the browser uploads straight to it and a guarded action records the address. An order line that picks a product copies the title, collection and price into itself and keeps only a pointer.

**Tech Stack:** As stage 3. New in this stage: `@vercel/blob` (Tasks 7 and 8 only). Read its docs as installed (`node_modules/@vercel/blob/README.md` and the docs at vercel.com/docs/vercel-blob) before writing a call: do not write its API from memory.

**Spec:** `docs/superpowers/specs/2026-12-06-admin-rebuild-design.md` (stage 4 of its Stages section; the Products, Orders, Data and "Later" sections). Read it, `CLAUDE.md`, and the `kit`, `architecture` and `orders` skills before any task. The survey this plan is written from is `.superpowers/sdd/stage-4-facts.md` (git-ignored; numbered facts such as B1.3 are cited below).

## Decisions taken for this stage

Dylan answered the stage 3 checkpoint with "Let's go on to stage four." The orchestrator settled what follows from the survey; each is Dylan's to overrule at the checkpoint.

- **A product has named options and variants, as Shopify has them** (facts B1.3, B3.2): up to two option names (`Color`; `Color` and `Size` on the shoe rack; none on the Holly), and one variant for each combination that is sold, each with its own price, shipping weight and "for sale". The spec's example was one flat list; the website already reads this shape, so the import loses nothing.
- **Every product has at least one variant.** A product with no options has exactly one, which holds its price.
- **The labs design sits on the product, and is optional.** Five Tiled tables and the shoe rack have no labs design (E18). A product in three sizes points at one design or none.
- **The three Mateo chairs stay three products** (E21). The one-page grouping stays in the website's code, where it is now.
- **Collections are a small table of the catalog's own** (handle, title, order), managed from the Products page. An order line still stores the collection's name, as stage 3 built it.
- **"Open in labs" opens labs' Design page, not the design itself** (A2.6, E14). Labs has no address for a design by id and labs is not changed in this project. The product shows the design's labs name and thumbnail so it can be picked there in one more click. Earmarked for labs: an address that opens a design by id.
- **The labs link is on the product, not on the build task** (E25). An order's item links to its product; nothing is stored on the task.
- **Photos are in one public Vercel Blob store.** Anyone holding a photo's address can load it, which is what the website will need. **Nothing in admin ever deletes a file from the store**: removing a photo or a product removes rows only. The database is branched for development and tests but the store is not, so a delete on a copy would delete what production shows (D2.13). Orphaned files cost almost nothing.
- **The browser uploads straight to the store** (D2.4): a camera photo is often over the 4.5 MB a Vercel Function accepts. A guarded route hands out the upload token; a guarded action records the address after checking the file is in our store.
- **The import keeps each photo in the format its name says** (PNG for `.png`, JPEG for `.jpg`), asked for through the Storefront API (B1.11, E8), under a fixed pathname, so a second run overwrites the same files and the copy and production share them.
- **The import ties a photo to a variant** by Shopify's own tie where exactly one variant points at the photo; otherwise by the variant whose option values all appear in the file name (the website's rule today, B1.8); otherwise to none. A file whose name contains `dimensions` is the dimensions drawing.
- **The import writes Shopify's values as they are**, including the chair colour `Rose` (the website calls it `Rosé`, B2.5). All 14 come in switched on for the website; nothing reads that switch yet.
- **A line that picks a product keeps its own title, collection and price**, copied at the moment of picking. Changing or deleting the product later changes no order.
- **`order_items` gains two nullable columns.** The migration rule is reworded to allow adding a nullable column to one of the rebuild's own tables (E2). Old tables, labs' tables and `users` stay untouchable.
- Tasks run one after another. Tasks 7 and 8 need the Blob store; the orchestrator creates it on Dylan's word and puts its token where the constraints say.

## Global Constraints

- Work only in `~/code/admin_rebuild` (branch `rebuild`). `~/code/admin_squarage` (the live admin, `main`), `~/code/labs` and `~/code/squarage` are read-only: read or copy files out of them, never write, never run their scripts. The one script that reads labs' code (Task 5) imports a file and writes only into this repo.
- Never run `drizzle-kit` in any form. Database changes are additive SQL files in `migrations/`, applied by `scripts/migrate.ts`, with plain `create table` (never `if not exists`). A file may add a nullable column to a table the rebuild made (this stage: `order_items`). Never alter or drop an old table, a labs table, or `users`; `labs_designs` is read, never written, and no foreign key of ours points at it (one exception: Task 5's browser spec inserts and deletes its own invented row on the tests' copy). An applied migration file is never edited.
- `.env.local` holds the connections (`DATABASE_URL`, the copy Dylan looks at; `E2E_DATABASE_URL`, the tests' copy) and, from Task 7, `BLOB_READ_WRITE_TOKEN`. Never edit it, print it, or run `vercel link` / `vercel env pull`. Never print a connection string, a token, `NEXTAUTH_SECRET` or the Shopify store's domain; a database is named only by its host's first label. Production is never touched in this stage.
- Every script that writes is a dry run unless `--apply --host <label>` is given, and its first line names the database's label and whether it writes. On the copy, a task applies only what its own steps say.
- Never print, log or commit a customer's name, email or address, or an email address or password hash from `users`. A saved labs design's name may be a customer's: show it in the app to admins, never in a log, a test's name or a report.
- **Nothing deletes from the Blob store.** No call to `del`, no `allowOverwrite` outside the import's fixed pathnames. Tests never call Blob, Shopify, labs or any outside service: a spec that needs a photo inserts its row directly with an address on the tests' own server.
- The kit rule holds: outside `src/kit`, `src/shell/Navigation.tsx` and `src/shell/AccountMenu.tsx`, only layout classes and kit parts. A missing part goes into `src/kit` with a demo on `/kit` and a test. No raw `<img>` outside the kit either (the rule does not catch it; the reviewers do).
- Every server action and route handler starts with `await requireSectionForAction('<section>')`; pages start with `await requireSection('<section>')`. Everything under `/products` and every catalog action is `products` (admin only). Order actions stay `orders`.
- Every action takes `unknown`, validates with zod, and returns `ActionResult`. It never throws to the client and never returns a raw error message. Client components call actions through `useAction` / `callAction`.
- The Neon HTTP driver has no interactive transactions. A write that must be all-or-nothing is one statement or one `sql.transaction([...])`; a write that depends on a check carries the check in its own `WHERE`. Every writer of `order_items` goes through `orderWrite` (the order's lock, the write, the reconcile).
- Money is integer cents, shown through `formatMoney`; weights are whole pounds; new row ids are `crypto.randomUUID()`.
- Playwright writes only to the tests' copy: every row a spec creates starts `E2E catalog: ` (a product's title) and is deleted by that spec, pass or fail.
- Copy a person reads: short sentences, plain words, no em dashes. One `primary` Button per view. Desktop only. Soft, not boxy: rounded, thin gray lines, nothing a page draws itself.
- Dev server: `http://127.0.0.1:3100`, never `localhost`. Do not stop or restart it; the orchestrator does. Never leave a deliberate break in the working tree unattended.
- Verify in this order: `npm run check`, then `npm run e2e`, then `npm run build:check`. Never plain `npm run build`. A red browser test on a loaded machine is re-run once on a quiet one before it is believed; a test is never weakened to pass.
- Commit after each step group with only that task's files. End commit messages with `Co-Authored-By: Claude <model name> <noreply@anthropic.com>`. Do not push.
- The tool's skill is `.claude/skills/products/SKILL.md`, with one line in `CLAUDE.md`'s Skills list. `CLAUDE.md` stays under 6,000 characters. No secrets, connection strings, database ids, database hosts, store ids or email addresses in docs, code or comments.

## Review Focus

Each line is pinned by a test in the task named.

1. A product never ends with no variant, and never with two variants carrying the same option values, whatever two tabs do at once (Task 4).
2. A photo's address is recorded only when the file is in our store; someone without `products` gets no upload token; removing a photo or a product deletes no file (Task 7).
3. Renaming, repricing or deleting a product changes no existing order line, build task or month on Numbers (Task 6).
4. The import run twice adds nothing; a batch with one bad row writes no row; `"450.0"` is 45,000 cents and `"1850.0"` is 185,000; the copy ends with 3 collections, 14 products, 84 variants, 134 photos, 2 of them dimensions drawings (Task 8).
5. A product whose labs design has been deleted in labs, or has left the manifest, still opens and says so; a saved design's SVG is only ever drawn as an image from a guarded route, never put into the page's HTML (Task 5).

## File Structure

```
migrations/0003_catalog.sql               catalog_collections, catalog_products, catalog_variants, catalog_photos; two columns on order_items
scripts/labs-presets.ts                   reads labs' presets, writes the manifest and the thumbnails (run with labs' tsconfig)
scripts/import-shopify.ts  importShopify.ts  importShopifyDatabase.ts     the Shopify import (dry run unless --apply)
public/presets/<id>.svg                   one thumbnail per labs preset
src/kit/  Photo MediaCard PickGrid FilePicker        new parts
src/catalog/  catalog.ts rules.ts queries.ts actions.ts presets.json presets.ts designs.ts
              shopifyImport.ts blob.ts
              ProductGrid.tsx NewProductButton.tsx CollectionsDialog.tsx DetailsCard.tsx
              VariantsCard.tsx VariantDialog.tsx DesignCard.tsx DesignPicker.tsx
              PhotosCard.tsx PhotoDialog.tsx ProductActions.tsx ProductPicker.tsx
src/app/(office)/products/{page.tsx,[id]/page.tsx,designs/[id]/thumb/route.ts}
src/app/api/catalog/upload/route.ts       hands out the upload token
tests/e2e/   catalog.spec.ts import-shopify.spec.ts
```

## Task order

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9 (orchestrator). Tasks 7 and 8 start only once the Blob store exists.

---

### Task 1: The catalog's tables

**Files:**
- Create: `migrations/0003_catalog.sql`
- Modify: `src/db/schema.ts`, `src/db/schema.test.ts`, `scripts/verify-schema.ts`, `.claude/skills/architecture/SKILL.md` (the migration rule), `CLAUDE.md` if it states the rule

**Interfaces:**
- Produces, in `src/db/schema.ts`: `catalogCollections`, `catalogProducts`, `catalogVariants`, `catalogPhotos`; `orderItems.productId`, `orderItems.variantId`.

- [ ] **Step 1: The migration**, constraint and index names as drizzle would name them:
  - `catalog_collections`: `id varchar(255)` pk; `handle varchar(100)` not null unique; `title varchar(100)` not null; `position integer` not null default 0; `created_at`, `updated_at timestamptz` not null default now().
  - `catalog_products`: `id` pk; `handle varchar(200)` not null unique; `title varchar(200)` not null; `description text` not null default `''`; `size_text text` not null default `''`; `product_type varchar(100)` not null default `''`; `tags jsonb` not null default `'[]'`; `collection_id` null references `catalog_collections` (no delete action: a collection in use cannot be deleted); `option_names jsonb` not null default `'[]'`; `design_id varchar(255)` null (a labs preset id or a `labs_designs` id; no foreign key); `on_website boolean` not null default false; `position integer` not null default 0; `shopify_id varchar(255)` null unique; the two timestamps.
  - `catalog_variants`: `id` pk; `product_id` not null references `catalog_products` on delete cascade; `position integer` not null default 0; `option_values jsonb` not null default `'[]'`; `price_cents integer` not null check 0 to 999999999; `weight_lb integer` null check `>= 0`; `for_sale boolean` not null default true; `shopify_id` null unique; timestamps; index on `product_id`.
  - `catalog_photos`: `id` pk; `product_id` not null references `catalog_products` on delete cascade; `position integer` not null default 0; `url text` not null; `pathname text` not null; `alt text` not null default `''`; `width integer` not null check `> 0`; `height integer` not null check `> 0`; `content_type varchar(100)` not null; `bytes integer` not null check `>= 0`; `is_dimensions boolean` not null default false; `variant_id` null references `catalog_variants` on delete set null; `shopify_id` null unique; timestamps; index on `product_id`.
  - `alter table order_items add column product_id varchar(255) references catalog_products (id) on delete set null, add column variant_id varchar(255) references catalog_variants (id) on delete set null;`
- [ ] **Step 2: Declare them** in `src/db/schema.ts` to match, column for column; add the four tables to `src/db/schema.test.ts` and `scripts/verify-schema.ts`.
- [ ] **Step 3: Reword the migration rule** in the architecture skill: a file creates tables and indexes, and may add a nullable column to a table the rebuild itself created; it never alters an old table, a labs table or `users`, never drops or renames, never writes rows.
- [ ] **Step 4: Apply and verify** by the skill's own steps: dry run, apply, dry run on the copy; the same with `--e2e`; `verify-schema` on both. Paste the first lines (labels only). `npm run check`, `npm run e2e`. Commit.

---

### Task 2: Kit parts for pictures and picking

**Files:**
- Create: `src/kit/Photo.tsx`, `MediaCard.tsx`, `PickGrid.tsx`, `FilePicker.tsx` (each + test), demos on `/kit`
- Modify: `.claude/skills/kit/SKILL.md`

**Interfaces:**
- `Photo({ src, alt, ratio?: 'square' | 'portrait' | 'wide', fit?: 'cover' | 'contain', rounded?: boolean })`: a plain `<img>` through `safeHttpUrl`, `loading="lazy"`, no referrer; a quiet gray box with no icon while there is no `src` or it fails to load. A site-relative `src` (starting `/`) is allowed as well as http and https.
- `MediaCard({ href, photo: { src: string | null; alt: string }, title, meta?: string, pill?: ReactNode })`: the whole card is one link; photo on top (portrait), title and a quiet meta line under it.
- `PickGrid<T>({ label, items, itemKey, photoOf, titleOf, metaOf?, selected, onSelect, empty })`: a grid of tiles, each a button with a `Photo` (`fit="contain"`) and a title; one selected at a time (`aria-pressed`), arrow keys and Tab both work.
- `FilePicker({ label, accept, multiple?, disabled?, onFiles(files: File[]) })`: a kit `Button` that opens the hidden file input; the input is reset after each pick so the same file can be picked twice.

- [ ] **Step 1:** Tests first for each part: `Photo` falls back on a missing, unsafe (`javascript:`) and failed address; `MediaCard` is one link with the title as its name; `PickGrid` selects with click, Enter and Space and reports the item; `FilePicker` hands over the files and takes a second pick of the same file.
- [ ] **Step 2:** Build them with the kit's own colours and radii (no new colour), check whether `LinkTiles` can share its tile styles with `PickGrid`, add a demo of each to `/kit`, and a line each in the kit skill.
- [ ] **Step 3:** `npm run check`, `npm run e2e` (`kit.spec.ts` gains the demos' smoke checks), `npm run build:check`. Commit.

---

### Task 3: Products, collections, and a product's page

**Files:**
- Create: `src/catalog/catalog.ts` (+ test), `rules.ts` (+ test), `queries.ts`, `actions.ts` (+ test), `ProductGrid.tsx`, `NewProductButton.tsx`, `CollectionsDialog.tsx`, `DetailsCard.tsx`, `ProductActions.tsx`, `src/app/(office)/products/[id]/page.tsx`, `tests/e2e/catalog.spec.ts`, `.claude/skills/products/SKILL.md`
- Modify: `src/app/(office)/products/page.tsx`, `tests/e2e/database.ts` (`deleteProductsNamed`, `deleteCollectionsNamed`), `CLAUDE.md`

**Interfaces:**
- `src/catalog/rules.ts` (pure): `slugOf(title: string): string` (lower case, accents folded, anything else to single hyphens, trimmed, at most 200: `The Short Corner` → `the-short-corner`, `Mateo Posé` → `mateo-pose`); `handleProblem(handle: string): string | null` (`^[a-z0-9]+(?:-[a-z0-9]+)*$`); `variantTitle(values: readonly string[]): string` (values joined with ` / `, `Default` for none); `priceLine(prices: readonly number[]): string` (`$450`, or `$350 to $550`).
- `src/catalog/queries.ts`: `listCollections()`, `listProducts({ collectionId? })` returning for each product its id, handle, title, collection title, `onWebsite`, lead photo (`url`, `alt`; the first by position that is not the dimensions drawing), variant count and prices; `getProduct(id)` with its variants and photos, or null.
- `src/catalog/actions.ts`: `createProduct({ title, collectionId })` (handle from `slugOf`, a number appended while taken; one variant at $0 in the same transaction; answers the id), `saveProductDetails({ id, title, handle, collectionId, description, sizeText, productType, tags })`, `setOnWebsite({ id, onWebsite })`, `deleteProduct({ id })`, `saveCollection({ id?, title, handle })`, `moveCollection({ id, direction })`, `deleteCollection({ id })`.

- [ ] **Step 1: The rules**, tests first, with the cases above and: `slugOf('  ')` is `''`; `handleProblem('The-Chuck')` is a message; `priceLine([45000, 45000])` is `$450`.
- [ ] **Step 2: The actions**, tests first. Refusals by message: a blank title (`Give it a name.`); a handle that is taken (`That address is taken.`, from the unique constraint, not a read); a collection that is not there; `deleteCollection` on one with products (`Move its products first.`). `deleteProduct` removes the product, its variants and photo rows in one statement and leaves order lines with a null pointer.
- [ ] **Step 3: The Products page** replaces the placeholder: a `PageHeader` with **Add product** (primary) and a quiet **Collections** button; `Tabs` for All and each collection (the address carries `?collection=<handle>`, an unknown handle falls back to All); a grid of `MediaCard`s (lead photo, title, `priceLine`, an "Off the website" `Pill` when off); an empty state. Add product asks for a name and a collection and opens the new product's page.
- [ ] **Step 4: Collections dialog:** the list in order, each with a menu (Rename, Move earlier, Move later, Delete), and an add row (title; handle from `slugOf`).
- [ ] **Step 5: A product's page** (`/products/[id]`, not found for an unknown id): the header with the title, an **On the website** `Toggle` that saves on change, and an actions menu (Delete, which asks first in a dialog with a `ConfirmButton`: "Its options, prices and photos go with it. Orders keep their items."). A **Details** card with Edit (dialog: Name, Address on the website, Collection, Description, Size, Type, Tags as comma-separated words). Cards for Design, Options and prices, and Photos arrive in Tasks 5, 4 and 7: do not stub them.
- [ ] **Step 6: Tests.** Unit: every refusal. Browser (`catalog.spec.ts`): an admin adds a collection and a product, edits its details, switches it off the website, sees it under its collection's tab, deletes it; a creator opening `/products` is refused and a direct call to `createProduct` is refused. Write the skill. Checks. Commit.

---

### Task 4: Options and variants

**Files:**
- Create: `src/catalog/VariantsCard.tsx`, `VariantDialog.tsx`, `OptionsDialog.tsx`
- Modify: `src/catalog/rules.ts` (+ test), `actions.ts` (+ test), `queries.ts`, `src/app/(office)/products/[id]/page.tsx`, `tests/e2e/catalog.spec.ts`, the products skill

**Interfaces:**
- `rules.ts`: `MAX_OPTIONS = 2`; `optionNamesProblem(names: readonly string[]): string | null` (at most two, none blank, no two alike without case); `valuesProblem(names, values): string | null` (one value for each name, none blank); `sameValues(a, b): boolean` (trimmed, without case).
- `actions.ts`: `saveOptionNames({ id, names, fill? })` (`fill`: the value every existing variant gets for a name being added; required then, never blank), `addVariant({ productId, values, priceCents, weightLb, forSale })`, `saveVariant({ id, values, priceCents, weightLb, forSale })`, `moveVariant({ id, direction })`, `removeVariant({ id })`.

- [ ] **Step 1: The rules**, tests first.
- [ ] **Step 2: The actions**, tests first; each check is in the write's own `WHERE`, not only in a read:
  - `addVariant` and `saveVariant` refuse values another variant of the product already has (`Another one already has these options.`), a price over the cap, a negative weight.
  - `removeVariant` refuses the last one (`A product needs at least one.`).
  - `saveOptionNames` rewrites every variant's values in the same transaction: a name added gives every existing variant the `fill` value (the dialog asks for it: "What is it for the ones you have?"), so no variant ever holds a blank value; a name removed drops that value, and is refused when it would leave two variants alike (`Two of them would be the same. Remove one first.`). Going to no options is refused while more than one variant exists.
  - A photo tied to a removed variant becomes tied to none (the table's own rule).
- [ ] **Step 3: The card** "Options and prices": the option names with Edit; the variants as a `List` (its `variantTitle`, price, weight, a quiet "Not for sale" pill), a row opening `VariantDialog` (one field for each option name, `MoneyField`, `NumberField` for pounds, a For sale `Toggle`, Remove with `ConfirmButton`), a row menu to move, and **Add** (the dialog opens with the last variant's price and weight filled in).
- [ ] **Step 4: Tests.** Browser: a product gets the option `Color`, three variants, one repriced, one removed, the last cannot be removed. Review Focus 1 on the tests' database through the actions directly: two `removeVariant` calls at once on a product with two variants leave one; two `addVariant` calls at once with the same values leave one; run each pair in both orders and together, with a held-lock or forced interleave if a plain race proves nothing (say which). Skill. Checks. Commit.

---

### Task 5: The labs design a product is made from

**Files:**
- Create: `scripts/labs-presets.ts`, `src/catalog/presets.ts` (+ test), `src/catalog/presets.json`, `public/presets/*.svg`, `src/catalog/designs.ts` (+ test), `DesignCard.tsx`, `DesignPicker.tsx`, `src/app/(office)/products/designs/[id]/thumb/route.ts` (+ test)
- Modify: `src/catalog/queries.ts`, `actions.ts` (+ test), `NewProductButton.tsx`, the product page, `tests/e2e/catalog.spec.ts`, the products skill, `package.json` (a `labs:presets` script)

**Interfaces:**
- `src/catalog/presets.ts`: `type Preset = { id: string; name: string; collection: string; variant: string | null; shelfType: string; thumb: boolean }`; `PRESETS: readonly Preset[]` (from `presets.json`); `manifestOf(designs: readonly { id: string; name: string; collection?: string; variant?: string; shelfType: string; svgPreview?: string }[]): { presets: Preset[]; thumbs: { id: string; svg: string }[] }` (pure, relative imports only, so the script can use it).
- `src/catalog/designs.ts`: `type DesignRef = { id: string; kind: 'preset' | 'saved'; name: string; collection: string; variant: string | null; thumbUrl: string | null }`; `designKind(id: string): 'preset' | 'saved'` (`preset-` prefix); `LABS_DESIGN_URL` (labs' Design page; reuse the labs address the shell already links to).
- `queries.ts`: `listDesigns(): Promise<DesignRef[]>` (the presets, then `labs_designs` rows with `deleted_at is null`, newest first, **never selecting `svg_preview`**); `getDesign(id): Promise<DesignRef | null>` (null for a preset no longer in the manifest, or a saved design that is gone or soft-deleted).
- `actions.ts`: `setProductDesign({ id, designId: string | null })` (refuses an id that `getDesign` does not know); `createProduct` takes an optional `designId`.

- [ ] **Step 1: `manifestOf`**, tests first: ids kept, a preset with no `svgPreview` has `thumb: false` and no thumb entry, two presets sharing an id throw.
- [ ] **Step 2: The script.** `npm run labs:presets` is `tsx --tsconfig ../labs/tsconfig.json scripts/labs-presets.ts` (facts A1.5: it must run under labs' tsconfig, so it uses no `@/` import of this repo). It imports `PRESET_DESIGNS` from labs, writes `src/catalog/presets.json` and one `public/presets/<id>.svg` for each thumbnail, removes `.svg` files for presets that are gone, and prints the counts. It writes nothing outside this repo. Run it: expect 32 presets and 30 thumbnails. Commit the output. A unit test holds the committed manifest: ids unique, and a file exists for exactly the presets with `thumb: true`.
- [ ] **Step 3: Saved designs' thumbnails** come from the guarded route: `GET /products/designs/<id>/thumb` answers the row's `svg_preview` as `image/svg+xml` with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`, `X-Content-Type-Options: nosniff` and `Cache-Control: private, max-age=3600`; 404 for an unknown or soft-deleted id or one with no preview. It is drawn only through `Photo` (an `<img>`), never injected. Test the headers, the 404s, and that a creator is refused.
- [ ] **Step 4: The picker and the card.** `DesignPicker` (a dialog): a search field over names, a `Segmented` for All, Presets, Saved, a `PickGrid` of designs, **No design**, and Use this design. `DesignCard` on the product's page: the thumbnail, the design's labs name, "Preset" or "Saved design", **Open labs** (a new tab, `LABS_DESIGN_URL`) with the line "Pick <name> in the Designs list.", and Change. When `getDesign` is null for a stored id: "This design is no longer in labs." with Change. With none: "No labs design." with Choose.
- [ ] **Step 5: Add product** becomes the spec's flow: the picker first (a design or No design), then the name and the collection. A design's labs name is offered as the starting name.
- [ ] **Step 6: Tests.** Unit: `getDesign` for a preset, a saved row, a soft-deleted row, an unknown id. Browser: a product made from a preset shows its thumbnail and name; changed to No design; Review Focus 5 with a product whose `design_id` is set directly to an id that does not exist. A saved design's name appears in no test title or assertion message: use a row the spec inserts with an invented name, in `labs_designs` on the tests' copy only (the one place a test writes that table; say so in the spec's header; delete it after). Skill. Checks. Commit.

---

### Task 6: An order item picked from the products

**Files:**
- Create: `src/catalog/ProductPicker.tsx`
- Modify: `src/orders/statements.ts`, `actions.ts` (+ test), `queries.ts`, `order.ts` (+ test), `ItemsCard.tsx`, `ItemDialog.tsx`, the order page, `src/catalog/rules.ts` (+ test), `queries.ts`, `tests/e2e/orders.spec.ts`, `tests/e2e/catalog.spec.ts`, the `orders` and products skills

**Interfaces:**
- `src/catalog/rules.ts`: `lineTitle(productTitle: string, values: readonly string[]): string` (`The Chuck, Yellow`; `The Shoe Rack, Oak / Large`; the bare title when there are no values).
- `src/orders/actions.ts`: `addOrderItem` also accepts `{ orderId, variantId }` in place of a title and price. `OrderItem` gains `productId: string | null`.
- `src/catalog/queries.ts`: `listPickable()`: products with their variants (title, price, for sale) and lead photo, for the picker. Called from the order page, which is `orders`.

- [ ] **Step 1: `lineTitle`**, tests first, and the same expression in SQL beside `buildTitleOf`, tied to the TypeScript by a real-database test over the shapes above (none, one, two values).
- [ ] **Step 2: `addLine` from a variant.** Still one statement inside `orderWrite`: it inserts from the variant and its product (title by the SQL `lineTitle`, collection the product's collection title or `''`, quantity 1, the variant's price, `product_id`, `variant_id`) and inserts nothing when the variant is gone, answered as `That product is gone.` `saveLine` is unchanged: a picked line's title, collection and price stay editable and the pointer stays.
- [ ] **Step 3: The picker.** `ItemsCard` gains a quiet **From products** button beside its one-line form: a dialog with a search field and a `PickGrid` of products; a product with one variant adds on Use; one with several shows its variants as a `List` to choose from. An item with a product shows a quiet link to it (`/products/<id>`) in its row and in `ItemDialog`. The Collection select offers the catalog's collection titles followed by the constant's names that are not among them.
- [ ] **Step 4: Three leftovers from stage 3's last re-check**, in the files this task already touches: `fromRead` on the read-worded returns of `cancelOrder`, `removeOrderItem`, `updateOrderItem`, `deleteOrder`, `saveOrderDetails` and `saveOrderMoney`; `saveOrderMoney`'s batch in `try`/`finally` with the revalidate; `ItemDialog` held open (`useHoldOpen`) while a state pick is saving.
- [ ] **Step 5: Tests.** Unit: the new input shape and refusals. Browser: an order gets an item from a product and one typed by hand; Review Focus 3: after the product is renamed, repriced and then deleted, the order's line, total, build task title and Numbers are unchanged and the line's link is gone. Skills. Checks. Commit.

---

### Task 7: Photos

Needs the Blob store: `BLOB_READ_WRITE_TOKEN` is in `.env.local`. If it is not, stop and report BLOCKED.

**Files:**
- Create: `src/catalog/blob.ts` (+ test), `src/app/api/catalog/upload/route.ts` (+ test), `src/catalog/PhotosCard.tsx`, `PhotoDialog.tsx`, `src/catalog/upload.ts` (the browser side)
- Modify: `package.json` (`@vercel/blob`), `src/catalog/actions.ts` (+ test), `queries.ts`, `rules.ts` (+ test), the product page, `tests/e2e/catalog.spec.ts`, `docs/swap-checklist.md`, the products and architecture skills

**Interfaces:**
- `src/catalog/blob.ts` (server only; the one file that imports `@vercel/blob`): `PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp']`; `MAX_PHOTO_BYTES = 25 * 1024 * 1024`; `storedPhoto(url: string): Promise<{ url: string; pathname: string; contentType: string; bytes: number } | null>` (asks the store about the address with the SDK's `head`; null when it is not in our store or is not one of `PHOTO_TYPES`).
- `rules.ts`: `uploadPath(productId: string, fileName: string): string` (`catalog/<product id>/<the name, made safe>`; the store adds a random suffix).
- `actions.ts`: `addPhoto({ productId, url, width, height })` (everything else comes from `storedPhoto`; placed last), `savePhoto({ id, alt, variantId, isDimensions })`, `movePhoto({ id, direction })`, `removePhoto({ id })` (the row only).

- [ ] **Step 1: The token route**, tests first with the SDK stood in: the guard first; then the SDK's client-upload handler, allowing only `PHOTO_TYPES`, at most `MAX_PHOTO_BYTES`, a random suffix, and only a pathname `uploadPath` would give for a product that exists. It does not rely on the store's completion callback (the middleware refuses a call with no session, and it cannot reach this machine).
- [ ] **Step 2: `addPhoto`**, tests first with `blob.ts` stood in: refuses an address `storedPhoto` does not know (`That file is not in the photo store.`), a product that is gone, a width or height outside 1 to 20,000. At most one photo of a product is the dimensions drawing: setting it on one clears it on the others in the same statement, and a dimensions drawing is tied to no variant.
- [ ] **Step 3: The card.** "Photos": **Add photos** (`FilePicker`, several at once; each file is measured in the browser, uploaded, then recorded; a line says `Uploading 2 of 5`, and a file that fails is named in a `Notice` while the rest carry on), then a grid of `Photo`s in order, each with its variant's title or "Every option" and a "Dimensions" pill, opening `PhotoDialog` (Alt text, Belongs to: every option or one variant, a Dimensions drawing `Toggle`, Move earlier, Move later, Remove with `ConfirmButton`). The first photo that is not the drawing is the product's lead photo on the grid.
- [ ] **Step 4: Try it for real, once,** on the dev server: upload one small image and one over 5 MB to a throwaway product, see both on the page, remove them and the product. Say in the report that the two files stay in the store by design, and give their pathnames.
- [ ] **Step 5: Tests.** Unit: the route's refusals and Review Focus 2 (no `products`, no token; a pathname for another product or outside `catalog/`). Browser, with photo rows inserted by the spec at an address on the tests' own server: reorder, alt text, tie to a variant, the dimensions switch moving from one photo to another, remove. A unit test greps `src/` and `scripts/` for a `del(` import from `@vercel/blob` and fails if one exists. The swap checklist gains: the store's token on Production and Preview. Skills. Checks. Commit.

---

### Task 8: The Shopify import

Needs the Blob store, as Task 7.

**Files:**
- Create: `src/catalog/shopifyImport.ts` (+ test), `scripts/import-shopify.ts`, `scripts/importShopify.ts` (+ test), `scripts/importShopifyDatabase.ts`, `tests/e2e/import-shopify.spec.ts`
- Modify: `.claude/skills/products/SKILL.md` (the runbook), `docs/swap-checklist.md`

**Interfaces:**
- `src/catalog/shopifyImport.ts` (pure): types for what the Storefront query returns; `centsOf(amount: string): number` (exact, from the decimal string, no float); `photoFormat(fileName: string): 'PNG' | 'JPG'`; `isDimensionsName(fileName: string): boolean`; `variantOfPhoto(photo, variants): string | null` (the decision in "Decisions taken"); `importPath(handle: string, imageId: string, fileName: string): string` (`catalog/shopify/<handle>/<the image's numeric id>-<file name>`); `mapShopifyProduct(product, collection): NewCatalogProduct` (product, variants, photos to fetch).
- `scripts/importShopify.ts`: `runImport(args, deps)` on the pattern of `scripts/carryOver.ts` (`deps`: the Storefront read, the photo fetch, the upload, the database, the log).

- [ ] **Step 1: The mapper**, tests first, on invented Storefront answers shaped like facts B1.3 to B1.9: a table with seven colours, one photo each; a product with no options (`Title: Default Title` becomes no option names and one variant); two options with price by size; three variants all pointing at photo 0 with file names that name the wood; a `…_dimensions.png`; `centsOf('450.0')`, `centsOf('1850.0')`, `centsOf('0.5')`; a description kept as plain text; `custom.size` and `custom.multisize` into `size_text`; tags; weights as whole pounds.
- [ ] **Step 2: The script**, on the carry-over pattern: the same first line, `--apply --host <label>`, `--production`. It reads the store's address and Storefront token from its own environment (`NEXT_PUBLIC_SHOPIFY_DOMAIN`, `NEXT_PUBLIC_SHOPIFY_STOREFRONT_ACCESS_TOKEN`, given on the command from the website's `.env.local` without printing them; the runbook writes the command out) and never prints either. It plans, and prints one line a product (handle, variants, photos, how many photos are tied to a variant, the dimensions drawing if any) and the totals. On apply it fetches and uploads the photos that have no row yet, one at a time, to their fixed pathnames, then writes everything in one `sql.transaction`: collections by handle, products, variants and photos by `shopify_id`, each `on conflict do nothing`. A photo that cannot be fetched or uploaded stops the run before any row is written. A second run uploads nothing and adds nothing. A dry run fetches each photo's headers only and totals the bytes.
- [ ] **Step 3: The write path, tested for real** on the tests' database with a stood-in Storefront answer, photo fetch and upload (no outside call), under handles starting `e2e-catalog-`: both products written with their variants and photos; a batch with one bad row writes nothing; a second run adds nothing; removed afterwards.
- [ ] **Step 4: Dry run on the copy.** Expected: 3 collections (Tiled 6, Warped 5, Posé 3), 14 products, 84 variants, 134 photos, 2 dimensions drawings, every price as in facts B1.3. Report each product's tied-photo count and anything that differs, without adjusting to fit.
- [ ] **Step 5: Apply on the copy.** Run it again and confirm it adds nothing. Open `/products` on the dev server and look at three products of different kinds (a table, a Warped shelf, the shoe rack): lead photo, variants, photos by variant. Paste both runs' totals in the report.
- [ ] **Step 6: The runbook** in the products skill (the commands, what a run prints, running twice, the undo: `delete from catalog_products where shopify_id is not null`, then the collections it made that are empty; the files stay) and a line on the swap checklist: the import on production, dry then applied, on Dylan's word, after the migrate.
- [ ] **Step 7:** Checks. Commit.

---

### Task 9 (orchestrator): Review, checklist, checkpoint

- [ ] Whole-branch review of the stage on the most capable model; one fix wave; one scoped re-check.
- [ ] `docs/swap-checklist.md` brought up to date (migration `0003`, the store's token, the import); push `rebuild`; the preview builds.
- [ ] Checkpoint with Dylan on `http://127.0.0.1:3100`: Products with his real catalog, a product's page, adding a product from a labs design, uploading a photo, an order item picked from the list. Every ruling listed with its cost. By hand afterwards, his: matching each imported product to its labs design.
