import { sql, type SQL } from 'drizzle-orm'
import type { SetupPlan } from './shippingSetup'

// The SQL of a save from the Shipping card. Kept free of `server-only` and the database, as the catalog's
// statements are: the browser spec sends these straight at the tests' database. Each runs after the product's
// row is locked (lockProduct, in one batch), so two saves on one product take turns.

/**
 * Writes the product's shipping and, in the same statement, every one of its variants': each gets the list of
 * the value it has for the option the boxes differ by, or null when they do not differ. When they differ, the
 * product is written only if every variant has a value that a list is for (a variant added since the card opened
 * has none, and nothing is written). Returns one row with `saved` (1 or 0).
 */
export function writeSetup(productId: string, plan: SetupPlan): SQL {
  const groups = sql`${JSON.stringify(plan.groups)}::jsonb`
  const place = plan.differBy === null ? sql`null::int` : sql`${plan.differBy}::int`
  const lists = sql`jsonb_to_recordset(${groups}) as g(value text, shipping jsonb)`
  return sql`
    with written as (
      update catalog_products p set shipping = ${JSON.stringify(plan.product)}::jsonb, updated_at = now()
      where p.id = ${productId}
        and (${place} is null or not exists (
          select 1 from catalog_variants v
          where v.product_id = p.id
            and not coalesce((v.option_values ->> ${place}) in (select g.value from ${lists}), false)
        ))
      returning p.id
    ), cleared as (
      update catalog_variants v set
        shipping = (select g.shipping from ${lists} where g.value = (v.option_values ->> ${place}) limit 1),
        updated_at = now()
      from written
      where v.product_id = written.id
      returning v.id
    )
    select (select count(*) from written)::int as saved`
}

/** Removes every override a product's variants have, leaving the product's own value: "Start over" on a product set by hand. */
export function clearOverrides(productId: string): SQL {
  return sql`update catalog_variants set shipping = null, updated_at = now() where product_id = ${productId} and shipping is not null returning id`
}
