---
name: products
description: Use when changing the Products page, collections, a product's page or its cards, a product's handle, details, tags or On the website switch, its option names or variants (prices, weights, for sale), or how a product is made or deleted
---

# Products

The studio's catalog: what the website sells. Admins only: the pages call `requireSection('products')` (a creator lands on Home), every action `requireSectionForAction('products')`. A product has a title, a handle (its address on the website, `/products/<handle>`), a collection or none, details (description, size, type, tags), an On the website switch, named options with a variant for each combination sold (each its own price), a labs design or none, and photos. Stage 4 builds it in tasks: so far the list, collections, and a product's page with its Options and prices and Details cards. The labs design and photos are cards added later.

## Files

```
src/catalog/catalog.ts        Collection, ProductSummary, Product, Variant, ProductPhoto; productPath, tagsOf, tagsText,
                              leadPhotoOf, pickCollection, productsHref (pure, client-safe)
src/catalog/rules.ts          slugOf, handleProblem, numberedHandle, firstFreeHandle, variantTitle, priceLine, HANDLE_MAX;
                              MAX_OPTIONS, OPTION_TEXT_MAX, optionNamesProblem, valuesProblem, sameValues, foldCase, TRIMMED,
                              optionChange, weightText (pure)
src/catalog/statements.ts     the SQL of every options and variants write: lockProduct, lockProductOfVariant, insertVariant,
                              updateVariant, deleteVariant, moveVariantRow, writeOptionNames; sameValuesSql (no server-only:
                              the browser spec sends them)
src/catalog/queries.ts        listCollections (in order), listProducts({ collectionId? }) (each with its collection's title,
                              lead photo, variant count and prices), getProduct(id) (variants and photos in order; null if none).
                              Throw with no database
src/catalog/actions.ts        createProduct, saveProductDetails, setOnWebsite, deleteProduct, saveCollection, moveCollection,
                              deleteCollection, saveOptionNames, addVariant, saveVariant, moveVariant, removeVariant (section products)
src/catalog/ProductGrid.tsx   the grid of MediaCards: lead photo, title, priceLine, "Off the website"; EmptyState (no hooks)
src/catalog/NewProductButton.tsx  the page's primary button: a name and a collection (the tab's, to start), then its page
src/catalog/CollectionsDialog.tsx the quiet Collections button: the list, each row's menu (Rename, Move earlier, Move later,
                              Delete, asked first), the add row
src/catalog/DetailsCard.tsx   the Details card and its Edit dialog (useCloseGuard)
src/catalog/VariantsCard.tsx  Options and prices: the option names with Edit, the variants as a List (a row opens it, its menu
                              moves it), Add
src/catalog/VariantDialog.tsx a variant's fields: a value for each option, Price, Weight (lb), For sale, Remove (asked first)
src/catalog/OptionsDialog.tsx the option names: renamed in place, one added with its fill, one removed on its own (asked first)
src/catalog/ProductActions.tsx the page header's On the website Toggle and the menu (Delete, asked first with ConfirmButton)
src/app/(office)/products/page.tsx, [id]/page.tsx
tests/e2e/catalog.spec.ts
```

## Rules

- **Handles.** `slugOf(title)`: lower case, accents folded (`Mateo Posé` is `mateo-pose`, `ß` is `ss`), anything else a single hyphen, none at either end, at most 200. `handleProblem` is the rule a typed one meets: `^[a-z0-9]+(?:-[a-z0-9]+)*$`, within the column's length (200 for a product, 100 for a collection). The field is labelled "Address on the website", with a quiet line under it reading `/products/<handle>` as it is typed.
- **A new product** (`createProduct`): handle `slugOf(title)`, or `product` for a title of only symbols; while it is taken, `-2`, `-3`, … (`firstFreeHandle`, cut to fit 200 by `numberedHandle`). The product (off the website, placed last) and its one variant at $0 are one `db.batch`. Two people adding one name at once both read it free; the unique index refuses the second, whose action reads the taken handles again and tries the next number, up to five times, then answers the plain failure. Never a raw constraint error.
- **Refusals come from the database, not a read first**: a handle taken (`23505` on `catalog_products_handle_unique` or `catalog_collections_handle_unique`) is `fields.handle` "That address is taken."; a collection that is not there (`23503` on `catalog_products_collection_id_catalog_collections_id_fk`) is `fields.collectionId` "That collection is gone."; deleting a collection still in use is refused by that same foreign key (it has no delete action): "Move its products first.". `refusedBy` (`src/lib/action.ts`) reads the code and constraint on the error or the driver's error drizzle wraps; any other database error is `failureOf`'s plain failure.
- **Tags** arrive as one comma-separated line from the dialog and are stored as a jsonb array (`tagsOf`): trimmed, no blanks, no repeats, in the order typed; at most 50, each at most 100. The dialog shows them back with `tagsText`.
- **Collections** are ordered by `position`; a new one goes last; `moveCollection` (`up` / `down`) trades places with its neighbour in one statement, as a quick link moves. The add row makes the handle from the title (`slugOf`); Rename edits both. The Products page's tabs are All and each collection, in order; the address carries `?collection=<handle>` and an unknown one is All (`pickCollection`). A product with no collection shows only under All. Add product starts on the tab's collection.
- **On the website** saves as it is flipped (`callAction`); a failure is a toast and the switch goes back. A flip while one saves is ignored. Nothing else reads the switch yet.
- **Delete a product** is one statement: its variants and photo rows cascade, an order line pointing at it keeps its own title and price with the pointer set null. No file is deleted from the photo store, ever. It asks first: "Its options, prices and photos go with it. Orders keep their items.", Delete then "Delete for good?".
- **The lead photo** is the first by position that is not the dimensions drawing (`leadPhotoOf`); with none, `MediaCard` shows the quiet fallback. A product's prices line is `priceLine` of its variants' prices: `$450`, or `$350 to $550`.

## Options and variants

- **The shape.** A product has up to two option names (`option_names`: `Color`; `Color` and `Size`; none) and its variants, each with one value for each name in the same places (`option_values`), a price, a shipping weight in whole pounds or none, and For sale. **Every product has at least one variant**; one with no options has exactly one, whose values are `[]` and whose title is `Default` (`variantTitle`). No two variants of a product have the same values, compared **trimmed and without case** (`sameValues`).
- **Every write is one transaction behind the product's lock** (`statements.ts`, run by `lockedWrite` in the actions): first `select id from catalog_products where id = $1 for update` (`lockProduct`, or `lockProductOfVariant` from a variant's id), then the write, whose own `WHERE` carries its check. The Neon HTTP driver has no interactive transactions and runs read committed, so a count in one statement and a delete in the next would both pass in two tabs at once; the lock makes the second wait, and its statement then sees what the first left. A read after a write that took nothing only words the refusal (and refreshes the pages).
  - `addVariant` / `saveVariant`: only while the values are one for each name and no other variant has the same ones (`not exists`, `sameValuesSql`), else "Another one already has these options." (or `valuesProblem`'s words). A new one goes last. Price 0 to 999,999,999 cents ("That is more than a price can be."), weight null or 0 to 100,000 ("A weight cannot be below zero.").
  - `removeVariant`: only while the product has another (the count in the delete itself), else "A product needs at least one.". One already gone is fine. A photo tied to it is tied to none (the photo's foreign key).
  - `moveVariant`: trades places with its neighbour, the product's variants renumbered 0, 1, 2… in one statement.
  - `saveOptionNames({ id, names, fill? })`: `optionNamesProblem` (two at most, none blank, no two alike without case), then `optionChange` against the names as read decides the write, which takes the product only while its names are still those ("The options have changed. Close this and look again." otherwise). The same count renames: no variant changes. One more adds a name at the end, and every variant gets `fill` for it ("What is it for the ones you have?", required: "Say what it is for the ones you have."): a new product's `[]` becomes `['Natural']`. One fewer drops that place from every variant, refused when two would then be alike ("Two of them would be the same. Remove one first."), which also refuses going to no options while more than one variant exists. Two added at once, or a removal with a rename, is refused. Reordering names is not offered, nor let in by the back door: a stored name (without case) typed at another place, in a rename or beside an add, is refused ("Options cannot swap places. Rename them one at a time."), since the values would stay put under the other name. `writeOptionNames` takes no `refused` change (its type excludes it).
- **`sameValues` and `sameValuesSql` are one rule in two languages**: trimmed of what JavaScript's `trim` takes (`TRIMMED`, the database's pattern built from it), then lower case one letter at a time (`foldCase`: the database's builtin C.UTF-8 `lower` has no final sigma and makes `İ` a plain `i`, where `toLowerCase` differs). The browser spec holds them equal over a list of shapes on the tests' database: change both together.
- **The card.** `VariantsCard` sits above Details: the names as a `Facts` row with Edit (`OptionsDialog`), then a `List` of the variants (`variantTitle`, a quiet Not for sale `Pill`, `weightText`, `formatMoney`). A row opens `VariantDialog`; with two or more, a row's menu (`Variant actions: <title>`) has Move earlier and Move later (`callAction`, a failure a toast). **Add** (the card's action, only once there is an option) opens New variant with the last variant's price and weight. In `OptionsDialog` each name's Remove (`Remove <name>`, then "Remove for good?") saves at once and is only offered while nothing else in the dialog has changed, so a removal is never mixed with a rename.

## The product's page

`/products/[id]` (not found for an unknown id): `PageHeader` with the title (the collection's title the quiet line under it) and `ProductActions`, then one column of cards, `flex flex-col gap-6`: `VariantsCard`, then `DetailsCard`. A later card is one line in that column. Design and Photos come in later tasks: none is stubbed.

## Traps

- The browser spec's products and collections are titled `E2E catalog: …`; a collection's handle, made from its title, starts `e2e-catalog-`. The UI makes every one; `deleteProductsNamed` then `deleteCollectionsNamed` (`tests/e2e/database.ts`) remove them after each test, products first, since a collection holding one cannot go.
- Client code imports `catalog.ts` and `rules.ts`, and `queries.ts` only with `import type`.
- `listProducts` reads the variants and photos of the listed products in two more queries, each in its order, and joins them in TypeScript; the catalog is small.
- **Two writes fired at once do not prove the lock.** The spec's race tests hold the product's row on a session of their own (`whileRowLocked('catalog_products', …)` in `tests/e2e/orders.ts`) while both calls are sent, wait until the database shows both waiting, then let go. Postgres queues a second writer behind the first one waiting, not the holder, so the wait counts a backend blocked by a backend blocked by the holder too. Without the lock the removes never wait and the adds both land (an insert's foreign-key check waits on the held row only after its `not exists` was read); without the count or the `not exists`, both land. The catalog spec's clean-up lets go of any row a cut-off test left held.
- A new writer of `catalog_variants` or of `option_names` takes `lockProduct` first, in one batch with its write, and carries its check in its own `WHERE`.
