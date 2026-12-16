import { sql, type SQL } from 'drizzle-orm'
import { TRIMMED, type OptionChange } from './rules'

// The SQL of every write to a product's options and variants. The Neon HTTP driver has no interactive
// transactions: a batch of statements is handed over at once, read committed. So each write is one transaction
// whose first statement locks the product's row, and whose write carries its own check in its WHERE: a product
// keeps at least one variant, and no two of its variants have the same option values. Two writes on one product
// then run one after another, and the second one's check sees what the first one left. Kept free of
// `server-only` and the database: the browser spec sends these straight at the tests' database.

/** The product's row, locked until the transaction ends: the first statement of every write to its variants or option names. */
export function lockProduct(productId: string): SQL {
  return sql`select id from catalog_products where id = ${productId} for update`
}

/**
 * The same lock, found from one of its variants (a variant never moves to another product). A variant that is
 * gone finds no product and locks nothing; the write after it then finds nothing either.
 */
export function lockProductOfVariant(variantId: string): SQL {
  return sql`select p.id from catalog_products p where p.id = (select v.product_id from catalog_variants v where v.id = ${variantId}) for update`
}

// What JavaScript's trim takes off either end (rules.ts), as a Postgres pattern
const TRIM_PATTERN = `^[${TRIMMED}]+|[${TRIMMED}]+$`

/** A jsonb array of option values as two are compared: each trimmed and lower case, in its place. */
function keysOf(values: SQL): SQL {
  return sql`coalesce((
    select jsonb_agg(lower(regexp_replace(e.value, ${TRIM_PATTERN}::text, '', 'g')) order by e.n)
    from jsonb_array_elements_text(${values}) with ordinality as e(value, n)
  ), '[]'::jsonb)`
}

/**
 * Whether two jsonb arrays of option values are the same: sameValues (rules.ts) in SQL, the same number, each
 * the same in its place, trimmed and without case. Change both together: the browser spec holds them equal.
 */
export function sameValuesSql(a: SQL, b: SQL): SQL {
  return sql`(${keysOf(a)} = ${keysOf(b)})`
}

const asJson = (values: readonly string[]) => sql`${JSON.stringify(values)}::jsonb`

export type VariantFields = { values: string[]; priceCents: number; weightLb: number | null; forSale: boolean }

/**
 * A new variant, last: only while the product is there, the values are one for each of its option names, and
 * no variant of it has the same values. Returns its id when added.
 */
export function insertVariant(variant: VariantFields & { id: string; productId: string }): SQL {
  const values = asJson(variant.values)
  return sql`
    insert into catalog_variants (id, product_id, position, option_values, price_cents, weight_lb, for_sale)
    select ${variant.id}, p.id, (select coalesce(max(v.position), -1) + 1 from catalog_variants v where v.product_id = p.id),
      ${values}, ${variant.priceCents}, ${variant.weightLb}::int, ${variant.forSale}
    from catalog_products p
    where p.id = ${variant.productId}
      and jsonb_array_length(p.option_names) = jsonb_array_length(${values})
      and not exists (select 1 from catalog_variants v where v.product_id = p.id and ${sameValuesSql(sql`v.option_values`, values)})
    returning id`
}

/**
 * Everything a variant has: only while the values are one for each of the product's option names and no other
 * variant of it has the same values. Returns its id when saved.
 */
export function updateVariant(variant: VariantFields & { id: string }): SQL {
  const values = asJson(variant.values)
  return sql`
    update catalog_variants v set option_values = ${values}, price_cents = ${variant.priceCents}, weight_lb = ${variant.weightLb}::int,
      for_sale = ${variant.forSale}, updated_at = now()
    from catalog_products p
    where v.id = ${variant.id} and p.id = v.product_id
      and jsonb_array_length(p.option_names) = jsonb_array_length(${values})
      and not exists (
        select 1 from catalog_variants o where o.product_id = v.product_id and o.id <> v.id and ${sameValuesSql(sql`o.option_values`, values)}
      )
    returning v.id`
}

/**
 * Removes a variant, only while its product has another: the count is in the delete itself. A photo tied to it
 * is tied to none (the photo's foreign key). Returns its id when it went.
 */
export function deleteVariant(variantId: string): SQL {
  return sql`
    delete from catalog_variants v
    where v.id = ${variantId} and (select count(*) from catalog_variants o where o.product_id = v.product_id) > 1
    returning v.id`
}

/**
 * One place earlier (`up`) or later (`down`): the variant trades places with its neighbour, the product's
 * variants numbered 0, 1, 2… in their order as it goes. Only rows whose number changes are written. At either
 * end it does nothing.
 */
export function moveVariantRow(variantId: string, direction: 'up' | 'down'): SQL {
  const step = direction === 'up' ? -1 : 1
  return sql`
    with ordered as (
      select o.id, o.position, (row_number() over (order by o.position, o.id))::int - 1 as at
      from catalog_variants o
      where o.product_id = (select product_id from catalog_variants where id = ${variantId})
    ), me as (
      select at from ordered where id = ${variantId}
    ), target as (
      select o.at from ordered o, me where o.at = me.at + ${step}::int
    ), moved as (
      select o.id, o.position as was, case when o.id = ${variantId} then t.at when o.at = t.at then m.at else o.at end as position
      from ordered o, me m, target t
    )
    update catalog_variants v set position = moved.position, updated_at = now()
    from moved where v.id = moved.id and moved.position <> moved.was
    returning v.id`
}

/**
 * The product's option names, and every variant's values with them, in one statement. It takes the product
 * only while its names are still `stored` (what the action read and planned `change` from: anything else since
 * and it writes nothing). Added (`fill` given): every variant gets `fill` as its value for the new name. Removed:
 * every variant loses the value in that place, only while no two variants would then be the same; gone to no
 * names, the product's photos are tied to no variant too. Renamed: no variant changes. Answers `saved`: 1 when
 * it took.
 */
export function writeOptionNames(write: { productId: string; stored: readonly string[]; names: readonly string[]; change: Exclude<OptionChange, { kind: 'refused' }>; fill: string | null }): SQL {
  const { productId, change } = write
  const alikeAfter =
    change.kind === 'remove'
      ? sql`and not exists (
          select 1 from catalog_variants a join catalog_variants b on b.product_id = a.product_id and a.id < b.id
          where a.product_id = ${productId} and ${sameValuesSql(sql`(a.option_values - ${change.at}::int)`, sql`(b.option_values - ${change.at}::int)`)}
        )`
      : sql``
  const rewrite =
    change.kind === 'add'
      ? sql`update catalog_variants v set option_values = v.option_values || jsonb_build_array(${write.fill}::text), updated_at = now()
          from taken where v.product_id = taken.id returning v.id`
      : change.kind === 'remove'
        ? sql`update catalog_variants v set option_values = v.option_values - ${change.at}::int, updated_at = now()
            from taken where v.product_id = taken.id returning v.id`
        : sql`select null::text as id where false`
  // Gone to no options, the one variant left is "Default": a photo tied to it would show and undo nothing, so the
  // product's photos are tied to none in the same statement
  const untie =
    write.names.length === 0
      ? sql`update catalog_photos ph set variant_id = null, updated_at = now()
          from taken where ph.product_id = taken.id and ph.variant_id is not null returning ph.id`
      : sql`select null::text as id where false`
  return sql`
    with taken as (
      select p.id from catalog_products p
      where p.id = ${productId} and p.option_names = ${asJson(write.stored)} ${alikeAfter}
    ), rewritten as (
      ${rewrite}
    ), untied as (
      ${untie}
    ), saved as (
      update catalog_products c set option_names = ${asJson(write.names)}, updated_at = now()
      from taken where c.id = taken.id returning c.id
    )
    select count(*)::int as saved from saved`
}

// Photos: the same shape. Every write to a product's photos is one transaction behind the product's lock, so
// two tabs at once run one after another: at most one dimensions drawing, the order numbered once. The files
// are in the photo store and nothing here touches them: a removed photo is a removed row.

/** The product's lock, found from one of its photos (a photo never moves to another product). */
export function lockProductOfPhoto(photoId: string): SQL {
  return sql`select p.id from catalog_products p where p.id = (select ph.product_id from catalog_photos ph where ph.id = ${photoId}) for update`
}

export type PhotoFile = { id: string; productId: string; url: string; pathname: string; width: number; height: number; contentType: string; bytes: number }

/** A new photo, last, with no alt text, tied to no variant: only while the product is there. Returns its id when added. */
export function insertPhoto(photo: PhotoFile): SQL {
  return sql`
    insert into catalog_photos (id, product_id, position, url, pathname, alt, width, height, content_type, bytes)
    select ${photo.id}, p.id, (select coalesce(max(ph.position), -1) + 1 from catalog_photos ph where ph.product_id = p.id),
      ${photo.url}, ${photo.pathname}, ${''}, ${photo.width}, ${photo.height}, ${photo.contentType}, ${photo.bytes}
    from catalog_products p
    where p.id = ${photo.productId}
    returning id`
}

/**
 * A photo's alt text, the variant it belongs to (null: every option) and whether it is the dimensions drawing,
 * in one statement. A variant is set only when it belongs to the photo's own product (the schema would take any
 * variant's id), so a variant of another product, or one gone, writes nothing. Made the drawing, it is the
 * product's only one: the others lose it in the same statement. A drawing belongs to no variant (the caller
 * hands null). Returns its id when saved.
 */
export function updatePhoto(photo: { id: string; alt: string; variantId: string | null; isDimensions: boolean }): SQL {
  return sql`
    with ok as (
      select ph.id, ph.product_id from catalog_photos ph
      where ph.id = ${photo.id}
        and (${photo.variantId}::text is null or exists (select 1 from catalog_variants v where v.id = ${photo.variantId} and v.product_id = ph.product_id))
    ), cleared as (
      update catalog_photos o set is_dimensions = false, updated_at = now()
      from ok where ${photo.isDimensions}::boolean and o.product_id = ok.product_id and o.id <> ok.id and o.is_dimensions
      returning o.id
    )
    update catalog_photos p set alt = ${photo.alt}, variant_id = ${photo.variantId}, is_dimensions = ${photo.isDimensions}::boolean, updated_at = now()
    from ok where p.id = ok.id
    returning p.id`
}

/**
 * One place earlier (`up`) or later (`down`) among its product's photos: it trades places with its neighbour,
 * the photos numbered 0, 1, 2… in their order as it goes (moveVariantRow's way). At either end it does nothing.
 */
export function movePhotoRow(photoId: string, direction: 'up' | 'down'): SQL {
  const step = direction === 'up' ? -1 : 1
  return sql`
    with ordered as (
      select o.id, o.position, (row_number() over (order by o.position, o.id))::int - 1 as at
      from catalog_photos o
      where o.product_id = (select product_id from catalog_photos where id = ${photoId})
    ), me as (
      select at from ordered where id = ${photoId}
    ), target as (
      select o.at from ordered o, me where o.at = me.at + ${step}::int
    ), moved as (
      select o.id, o.position as was, case when o.id = ${photoId} then t.at when o.at = t.at then m.at else o.at end as position
      from ordered o, me m, target t
    )
    update catalog_photos v set position = moved.position, updated_at = now()
    from moved where v.id = moved.id and moved.position <> moved.was
    returning v.id`
}

/** Removes a photo's row. Its file stays in the store: nothing deletes from it. */
export function deletePhoto(photoId: string): SQL {
  return sql`delete from catalog_photos where id = ${photoId} returning id`
}
