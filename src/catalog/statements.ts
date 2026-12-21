import { sql, type SQL } from 'drizzle-orm'
import type { PhotoPlace } from './photoOrder'
import type { PriceScope } from './pricing'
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
 * no variant of it has the same values. A price or a weight that is not given is the product's last variant's,
 * read in this statement behind the lock (the product page gives no weight, and a price only when the product's
 * prices differ: so a page that is behind cannot give a new one an old price). Returns its id when added.
 */
export function insertVariant(variant: Pick<VariantFields, 'values' | 'forSale'> & Partial<Pick<VariantFields, 'priceCents' | 'weightLb'>> & { id: string; productId: string }): SQL {
  const values = asJson(variant.values)
  const ofLast = (column: SQL) => sql`(select ${column} from catalog_variants v where v.product_id = p.id order by v.position desc, v.id desc limit 1)`
  const price = variant.priceCents === undefined ? sql`coalesce(${ofLast(sql`v.price_cents`)}, 0)` : sql`${variant.priceCents}`
  const weight = variant.weightLb === undefined ? ofLast(sql`v.weight_lb`) : sql`${variant.weightLb}::int`
  return sql`
    insert into catalog_variants (id, product_id, position, option_values, price_cents, weight_lb, for_sale)
    select ${variant.id}, p.id, (select coalesce(max(v.position), -1) + 1 from catalog_variants v where v.product_id = p.id),
      ${values}, ${price}, ${weight}, ${variant.forSale}
    from catalog_products p
    where p.id = ${variant.productId}
      and jsonb_array_length(p.option_names) = jsonb_array_length(${values})
      and not exists (select 1 from catalog_variants v where v.product_id = p.id and ${sameValuesSql(sql`v.option_values`, values)})
    returning id`
}

/**
 * A variant's values and whether it is for sale: only while the values are one for each of the product's option
 * names and no other variant of it has the same values. Its price and its weight are written only when given: the
 * product page gives neither (the price is the Prices block's, updatePrices; the weight the Shipping card's), so a
 * save from a page that is behind cannot put an old price back. Returns its id when saved.
 */
export function updateVariant(variant: Pick<VariantFields, 'values' | 'forSale'> & Partial<Pick<VariantFields, 'priceCents' | 'weightLb'>> & { id: string }): SQL {
  const values = asJson(variant.values)
  const price = variant.priceCents === undefined ? sql`` : sql` price_cents = ${variant.priceCents},`
  const weight = variant.weightLb === undefined ? sql`` : sql` weight_lb = ${variant.weightLb}::int,`
  return sql`
    update catalog_variants v set option_values = ${values},${price}${weight}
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
 * One price, set on the product's variants the scope names: every one of them, the ones whose value for the
 * option at `at` is `value` (compared as sameValues compares: trimmed, without case), or one variant, only while
 * it is the product's own. Nothing else of a variant changes. Returns the id of each one it is set on.
 */
export function updatePrices(productId: string, scope: PriceScope, priceCents: number): SQL {
  const which =
    scope.kind === 'all'
      ? sql`true`
      : scope.kind === 'variant'
        ? sql`v.id = ${scope.variantId}`
        : sameValuesSql(sql`jsonb_build_array(v.option_values ->> ${scope.at}::int)`, asJson([scope.value]))
  return sql`
    update catalog_variants v set price_cents = ${priceCents}::int, updated_at = now()
    where v.product_id = ${productId} and ${which}
    returning v.id`
}

/**
 * The photos tied to a variant show that variant's values (catalog_photos.option_values: what the website reads
 * to pick a photo for a finish, a size or a colour). Run in the same transaction after a write that changes a
 * variant's values, so the two never part: every photo of the product tied to a variant gets that variant's
 * values where they differ. A photo tied to none is left as it is.
 */
export function syncPhotoValues(productId: SQL): SQL {
  return sql`
    update catalog_photos ph set option_values = v.option_values, updated_at = now()
    from catalog_variants v
    where v.product_id = (${productId}) and ph.variant_id = v.id and ph.product_id = v.product_id and ph.option_values <> v.option_values
    returning ph.id`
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
  // product's photos are tied to none, and show no option value, in the same statement
  const untie =
    write.names.length === 0
      ? sql`update catalog_photos ph set variant_id = null, option_values = '[]'::jsonb, updated_at = now()
          from taken where ph.product_id = taken.id and (ph.variant_id is not null or ph.option_values <> '[]'::jsonb) returning ph.id`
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

/** The option values a photo shows once it belongs to this variant: the variant's own, or none for every option (null) and for a variant that is gone. */
function valuesOfVariant(variantId: string | null): SQL {
  return sql`coalesce((select v.option_values from catalog_variants v where v.id = ${variantId}), '[]'::jsonb)`
}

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
 * A photo's alt text, what it belongs to and whether it is the dimensions drawing, in one statement.
 *
 * `variantId` is sent only when what it belongs to is being CHANGED (a variant, or null for every option); left
 * out, what the photo is tied to and what it shows stay exactly as they are, so saving the alt text never moves a
 * photo between the website's slideshows. A variant is set only when it belongs to the photo's own product (the
 * schema would take any variant's id), so a variant of another product, or one gone, writes nothing. Changed, the
 * photo is tied to that variant (or none) and shows its values (or none); only one already tied so AND already in
 * that box by what it shows (`inBoxSql`) keeps the values it has.
 *
 * Made the drawing, it is the product's only one: the others lose it in the same statement. A drawing belongs to
 * no variant and shows nothing, whatever is sent. Returns its id when saved.
 */
export function updatePhoto(photo: { id: string; alt: string; variantId?: string | null; isDimensions: boolean }): SQL {
  const changing = photo.variantId !== undefined
  const variantId = photo.variantId ?? null
  return sql`
    with ok as (
      select ph.id, ph.product_id from catalog_photos ph
      where ph.id = ${photo.id}
        and (not ${changing}::boolean or ${variantId}::text is null or exists (select 1 from catalog_variants v where v.id = ${variantId} and v.product_id = ph.product_id))
    ), cleared as (
      update catalog_photos o set is_dimensions = false, updated_at = now()
      from ok where ${photo.isDimensions}::boolean and o.product_id = ok.product_id and o.id <> ok.id and o.is_dimensions
      returning o.id
    )
    update catalog_photos p set alt = ${photo.alt}, is_dimensions = ${photo.isDimensions}::boolean,
      variant_id = case
        when ${photo.isDimensions}::boolean then null
        when ${changing}::boolean then ${variantId}::text
        else p.variant_id
      end,
      option_values = case
        when ${photo.isDimensions}::boolean then '[]'::jsonb
        when not ${changing}::boolean then p.option_values
        when p.variant_id is not distinct from ${variantId}::text and ${inBoxSql(sql`p.option_values`, sql`p.product_id`, variantId)} then p.option_values
        else ${valuesOfVariant(variantId)}
      end,
      updated_at = now()
    from ok where p.id = ok.id
    returning p.id`
}

/** A photo and where it is put (PhotoPlace, photoOrder.ts): with no box just before another photo or last; with `box` in that box (a variant's, or null: every option's), and with `before` too at a place among that box's photos. */
export type PhotoPlacing = PhotoPlace & { id: string }

/**
 * Whether a photo (its `option_values` and `product_id`, as SQL) is in a box: boxVariantOf (photoOrder.ts) in SQL.
 * A variant's box: the photo shows some values and they are that variant's (sameValuesSql). Every option's (null):
 * it shows none, or values no variant of its product has. Never by `variant_id`: the website's page with a
 * slideshow for each files a photo by what it shows. Change both together: the browser spec holds them equal.
 */
function inBoxSql(values: SQL, productId: SQL, variantId: string | null): SQL {
  if (variantId !== null) {
    return sql`(jsonb_array_length(${values}) > 0 and coalesce((select ${sameValuesSql(sql`bv.option_values`, values)} from catalog_variants bv where bv.id = ${variantId}), false))`
  }
  return sql`(jsonb_array_length(${values}) = 0 or not exists (select 1 from catalog_variants bv where bv.product_id = ${productId} and ${sameValuesSql(sql`bv.option_values`, values)}))`
}

/**
 * Puts one photo somewhere, in one statement (run behind the product's lock): placePhotoIn (photoOrder.ts) in SQL.
 * The photos are numbered 0, 1, 2… as it goes and only rows that change are written. Said by ids, never by
 * places, so a move made from a page that is behind lands where it was meant, or not at all.
 *
 * With no box (a product with one grid): taken out and put just before `before`, or last (null).
 *
 * With a box (a variant's, only while it is the photo's own product's; or null, every option's), two rules that
 * make every move one the page can undo exactly:
 * - **To another box its place in the product's order never changes.** It then belongs to that variant and shows
 *   its values, or belongs to every option and shows none. One row is written.
 * - **A place among a box's photos (`before`: one of them, or null for last of them) rearranges that box's photos
 *   among the places they already hold.** No photo of another box moves.
 * A photo put in the box it is ALREADY in (`inBoxSql`) keeps what it is tied to and what it shows: a reorder
 * changes places only, never which slideshow the website files it in (its `option_values`). The drawing is in no
 * box: with a box it is refused.
 *
 * Answers `found` (1: the photo is there and may go in that box), `placed` (1: where it goes was found; `before`
 * gone, or not one of that box's photos, writes nothing) and `written` (rows changed).
 */
export function placePhotoRow(place: PhotoPlacing): SQL {
  const setBox = place.box !== undefined
  const variantId = place.box?.variantId ?? null
  const values = valuesOfVariant(variantId)
  const placing = place.before !== undefined
  const before = place.before ?? null
  // The photos that share places with it: its box's (the drawing is in none), or with no box every photo
  const sharing = setBox ? sql`(not o.is_dimensions and ${inBoxSql(sql`o.option_values`, sql`o.product_id`, variantId)})` : sql`true`
  return sql`
    with me as (
      select ph.id, ph.product_id, (${setBox}::boolean and not ${inBoxSql(sql`ph.option_values`, sql`ph.product_id`, variantId)}) as changes_box
      from catalog_photos ph
      where ph.id = ${place.id}
        and (not ${setBox}::boolean or (not ph.is_dimensions and (${variantId}::text is null or exists (select 1 from catalog_variants v where v.id = ${variantId} and v.product_id = ph.product_id))))
    ), ordered as (
      select o.id, o.position, o.product_id, o.option_values, o.is_dimensions, (row_number() over (order by o.position, o.id))::int - 1 as at
      from catalog_photos o join me on o.product_id = me.product_id
    ), members as (
      select o.id, o.at from ordered o, me where o.id = me.id or ${sharing}
    ), others as (
      select m.id, m.at, (row_number() over (order by m.at))::int - 1 as nth from members m, me where m.id <> me.id
    ), spot as (
      select case
        when ${before}::text is not null then (select o.nth from others o where o.id = ${before})
        else (select count(*)::int from others)
      end as nth
      from me
      where ${placing}::boolean
    ), lined as (
      select l.id, (row_number() over (order by l.key, l.id))::int as nth
      from (
        select o.id, o.nth::numeric as key from others o
        union all
        select me.id, s.nth - 0.5 from me, spot s
      ) l
      where (select nth from spot) is not null
    ), places as (
      select m.at, (row_number() over (order by m.at))::int as nth from members m
    ), placed as (
      select o.id, o.position as was, (o.id = me.id and me.changes_box) as boxed,
        coalesce((select p.at from lined l join places p on p.nth = l.nth where l.id = o.id), o.at) as position
      from ordered o, me
      where not ${placing}::boolean or (select nth from spot) is not null
    ), written as (
      update catalog_photos p set
        position = placed.position,
        variant_id = case when placed.boxed then ${variantId}::text else p.variant_id end,
        option_values = case when placed.boxed then ${values} else p.option_values end,
        updated_at = now()
      from placed
      where p.id = placed.id
        and (placed.position <> placed.was
          or (placed.boxed and (p.variant_id is distinct from ${variantId}::text or p.option_values <> ${values})))
      returning p.id
    )
    select (select count(*)::int from me) as found,
      (select count(*)::int from me where not ${placing}::boolean or (select nth from spot) is not null) as placed,
      (select count(*)::int from written) as written`
}

/** A move to put back: `PhotoUndo` (photoOrder.ts). */
export type PhotoRestoring = { id: string; rows: readonly { id: string; left: number; was: number }[]; left: { variantId: string | null; optionValues: readonly string[] }; was: { variantId: string | null; optionValues: readonly string[] } }

/**
 * Puts the photos back as they were before one move (Undo), in one statement behind the product's lock. A compare
 * and set: it writes only while the product's photos are EXACTLY as the move left them (the same photos, each at
 * the position sent as `left`, the moved one tied to and showing what the move gave it), so whatever happened
 * since, it puts everything back or changes nothing. The positions to put back (`was`) must be all different (gaps
 * are fine): two photos at one place would leave the website's order to their ids, and no page sends that
 * (`undoOf` offers no Undo from stored positions with a tie). Then every photo takes the position it had (`was`, the
 * stored numbers, gaps and all) and the moved one what it was tied to and showed.
 *
 * What it showed comes from the browser, so it is written only when it could have been there: the drawing is
 * given nothing, a variant must be the product's own, there are no more values than the product has options,
 * and each value is one of the product's own (trimmed, without case; the spelling sent is kept, as the row had
 * it). That lets Undo give back what no screen can make (a finish alone on a product with sizes) and nothing else.
 *
 * Answers `asleft` (1: the photos were as the move left them), `allowed` (1: what it showed may be written) and
 * `written` (rows changed).
 */
export function restorePhotoRows(undo: PhotoRestoring): SQL {
  const wasValues = asJson(undo.was.optionValues)
  const key = (text: SQL) => sql`lower(regexp_replace(${text}, ${TRIM_PATTERN}::text, '', 'g'))`
  const sameTie = undo.left.variantId === undo.was.variantId && JSON.stringify(undo.left.optionValues) === JSON.stringify(undo.was.optionValues)
  return sql`
    with me as (
      select ph.id, ph.product_id, ph.is_dimensions, ph.variant_id, ph.option_values from catalog_photos ph where ph.id = ${undo.id}
    ), sent as (
      select r.id, r."left", r.was from jsonb_to_recordset(${JSON.stringify(undo.rows)}::jsonb) as r(id text, "left" int, was int)
    ), asleft as (
      select me.id, me.product_id, me.is_dimensions from me
      where me.variant_id is not distinct from ${undo.left.variantId}::text
        and me.option_values = ${asJson(undo.left.optionValues)}
        and (select count(*) from sent) = (select count(distinct s.id) from sent s)
        and (select count(*) from sent) = (select count(distinct s.was) from sent s)
        and (select count(*) from sent) = (select count(*) from catalog_photos p where p.product_id = me.product_id)
        and not exists (
          select 1 from catalog_photos p left join sent s on s.id = p.id
          where p.product_id = me.product_id and (s.id is null or p.position <> s."left")
        )
    ), allowed as (
      select a.id, a.product_id from asleft a
      where ${sameTie}::boolean
        or (not a.is_dimensions
          and (${undo.was.variantId}::text is null or exists (select 1 from catalog_variants v where v.id = ${undo.was.variantId} and v.product_id = a.product_id))
          and jsonb_array_length(${wasValues}) <= (select jsonb_array_length(pr.option_names) from catalog_products pr where pr.id = a.product_id)
          and not exists (
            select 1 from jsonb_array_elements_text(${wasValues}) as e(value)
            where not exists (
              select 1 from catalog_variants v, jsonb_array_elements_text(v.option_values) as own(value)
              where v.product_id = a.product_id and ${key(sql`own.value`)} = ${key(sql`e.value`)}
            )
          ))
    ), written as (
      update catalog_photos p set
        position = s.was,
        variant_id = case when p.id = a.id then ${undo.was.variantId}::text else p.variant_id end,
        option_values = case when p.id = a.id then ${wasValues} else p.option_values end,
        updated_at = now()
      from allowed a, sent s
      where p.id = s.id and p.product_id = a.product_id
        and (p.position <> s.was or (p.id = a.id and (p.variant_id is distinct from ${undo.was.variantId}::text or p.option_values <> ${wasValues})))
      returning p.id
    )
    select (select count(*)::int from asleft) as asleft, (select count(*)::int from allowed) as allowed, (select count(*)::int from written) as written`
}

/**
 * The one photo a variant has, for a product the website shows one photo a colour: `photoId` then belongs to the
 * variant and shows its values, and every other photo tied to that variant belongs to every option and shows
 * none, in one statement. With null the variant has no photo. Only while the photo is the variant's own
 * product's and is not the drawing. Answers `variant` (1: it is there), `allowed` (1: the photo may be its) and
 * `written` (rows changed).
 */
export function setVariantPhotoRow(choice: { variantId: string; photoId: string | null }): SQL {
  return sql`
    with variant as (
      select v.id, v.product_id, v.option_values from catalog_variants v where v.id = ${choice.variantId}
    ), allowed as (
      select variant.* from variant
      where ${choice.photoId}::text is null
        or exists (select 1 from catalog_photos ph where ph.id = ${choice.photoId} and ph.product_id = variant.product_id and not ph.is_dimensions)
    ), written as (
      update catalog_photos p set
        variant_id = case when p.id = ${choice.photoId}::text then allowed.id else null end,
        option_values = case when p.id = ${choice.photoId}::text then allowed.option_values else '[]'::jsonb end,
        updated_at = now()
      from allowed
      where p.product_id = allowed.product_id
        and (p.id = ${choice.photoId}::text or p.variant_id = allowed.id)
        and (p.id is distinct from ${choice.photoId}::text or p.variant_id is distinct from allowed.id or p.option_values <> allowed.option_values)
      returning p.id
    )
    select (select count(*)::int from variant) as variant, (select count(*)::int from allowed) as allowed, (select count(*)::int from written) as written`
}

/** Removes a photo's row. Its file stays in the store: nothing deletes from it. */
export function deletePhoto(photoId: string): SQL {
  return sql`delete from catalog_photos where id = ${photoId} returning id`
}
