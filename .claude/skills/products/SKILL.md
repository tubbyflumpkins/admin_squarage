---
name: products
description: Use when changing the Products page, collections, a product's page or its cards, a product's handle, details, tags or On the website switch, or how a product is made or deleted
---

# Products

The studio's catalog: what the website sells. Admins only: the pages call `requireSection('products')` (a creator lands on Home), every action `requireSectionForAction('products')`. A product has a title, a handle (its address on the website, `/products/<handle>`), a collection or none, details (description, size, type, tags), an On the website switch, named options with a variant for each combination sold (each its own price), a labs design or none, and photos. Stage 4 builds it in tasks: this one is the list, collections and a product's page with its Details card. Options and prices, the labs design and photos are cards added later.

## Files

```
src/catalog/catalog.ts        Collection, ProductSummary, Product, Variant, ProductPhoto; productPath, tagsOf, tagsText,
                              leadPhotoOf, pickCollection, productsHref (pure, client-safe)
src/catalog/rules.ts          slugOf, handleProblem, numberedHandle, firstFreeHandle, variantTitle, priceLine, HANDLE_MAX (pure)
src/catalog/queries.ts        listCollections (in order), listProducts({ collectionId? }) (each with its collection's title,
                              lead photo, variant count and prices), getProduct(id) (variants and photos in order; null if none).
                              Throw with no database
src/catalog/actions.ts        createProduct, saveProductDetails, setOnWebsite, deleteProduct, saveCollection, moveCollection,
                              deleteCollection (section products)
src/catalog/ProductGrid.tsx   the grid of MediaCards: lead photo, title, priceLine, "Off the website"; EmptyState (no hooks)
src/catalog/NewProductButton.tsx  the page's primary button: a name and a collection (the tab's, to start), then its page
src/catalog/CollectionsDialog.tsx the quiet Collections button: the list, each row's menu (Rename, Move earlier, Move later,
                              Delete, asked first), the add row
src/catalog/DetailsCard.tsx   the Details card and its Edit dialog (useCloseGuard)
src/catalog/ProductActions.tsx the page header's On the website Toggle and the menu (Delete, asked first with ConfirmButton)
src/app/(office)/products/page.tsx, [id]/page.tsx
tests/e2e/catalog.spec.ts
```

## Rules

- **Handles.** `slugOf(title)`: lower case, accents folded (`Mateo Posé` is `mateo-pose`, `ß` is `ss`), anything else a single hyphen, none at either end, at most 200. `handleProblem` is the rule a typed one meets: `^[a-z0-9]+(?:-[a-z0-9]+)*$`, within the column's length (200 for a product, 100 for a collection). The field is labelled "Address on the website", with a quiet line under it reading `/products/<handle>` as it is typed.
- **A new product** (`createProduct`): handle `slugOf(title)`, or `product` for a title of only symbols; while it is taken, `-2`, `-3`, … (`firstFreeHandle`, cut to fit 200 by `numberedHandle`). The product (off the website, placed last) and its one variant at $0 are one `db.batch`. Two people adding one name at once both read it free; the unique index refuses the second, whose action reads the taken handles again and tries the next number, up to five times, then answers the plain failure. Never a raw constraint error.
- **Refusals come from the database, not a read first**: a handle taken (`23505` on `catalog_products_handle_unique` or `catalog_collections_handle_unique`) is `fields.handle` "That address is taken."; a collection that is not there (`23503` on `catalog_products_collection_id_catalog_collections_id_fk`) is `fields.collectionId` "That collection is gone."; deleting a collection still in use is refused by that same foreign key (it has no delete action): "Move its products first.". `refusedBy` in `actions.ts` reads the code and constraint on the error or the driver's error drizzle wraps; any other database error is `failureOf`'s plain failure.
- **Tags** arrive as one comma-separated line from the dialog and are stored as a jsonb array (`tagsOf`): trimmed, no blanks, no repeats, in the order typed; at most 50, each at most 100. The dialog shows them back with `tagsText`.
- **Collections** are ordered by `position`; a new one goes last; `moveCollection` (`up` / `down`) trades places with its neighbour in one statement, as a quick link moves. The add row makes the handle from the title (`slugOf`); Rename edits both. The Products page's tabs are All and each collection, in order; the address carries `?collection=<handle>` and an unknown one is All (`pickCollection`). A product with no collection shows only under All. Add product starts on the tab's collection.
- **On the website** saves as it is flipped (`callAction`); a failure is a toast and the switch goes back. A flip while one saves is ignored. Nothing else reads the switch yet.
- **Delete a product** is one statement: its variants and photo rows cascade, an order line pointing at it keeps its own title and price with the pointer set null. No file is deleted from the photo store, ever. It asks first: "Its options, prices and photos go with it. Orders keep their items.", Delete then "Delete for good?".
- **The lead photo** is the first by position that is not the dimensions drawing (`leadPhotoOf`); with none, `MediaCard` shows the quiet fallback. A product's prices line is `priceLine` of its variants' prices: `$450`, or `$350 to $550`.

## The product's page

`/products/[id]` (not found for an unknown id): `PageHeader` with the title (the collection's title the quiet line under it) and `ProductActions`, then one column of cards, `flex flex-col gap-6`. A later card is one line in that column, above or below `DetailsCard`. Design, Options and prices, and Photos come in later tasks: none is stubbed.

## Traps

- The browser spec's products and collections are titled `E2E catalog: …`; a collection's handle, made from its title, starts `e2e-catalog-`. The UI makes every one; `deleteProductsNamed` then `deleteCollectionsNamed` (`tests/e2e/database.ts`) remove them after each test, products first, since a collection holding one cannot go.
- Client code imports `catalog.ts` and `rules.ts`, and `queries.ts` only with `import type`.
- `listProducts` reads the variants and photos of the listed products in two more queries and joins them in TypeScript; the catalog is small.
