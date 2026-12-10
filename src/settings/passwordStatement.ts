import { sql, type SQL } from 'drizzle-orm'

/**
 * The one statement that sets a person's password hash and cuts off every session they signed in before it:
 * their `session_cutoffs.valid_after` becomes the database's `now()`, inserted or moved forward. One statement,
 * so the hash and the cutoff are written together or not at all (the Neon HTTP driver has no interactive
 * transactions). With `heldTo`, it writes only while the stored hash is still that one, so a change meanwhile is
 * not written over. One row: `changed` (the password and the cutoff were written).
 */
export function passwordUpdate(args: { userId: string; hash: string; heldTo?: string }): SQL {
  const held = args.heldTo === undefined ? sql`` : sql` and password = ${args.heldTo}`
  return sql`
    with changed as (
      update users set password = ${args.hash}
      where id = ${args.userId}${held}
      returning id
    ), cut as (
      insert into session_cutoffs (user_id, valid_after)
      select id, now() from changed
      on conflict (user_id) do update set valid_after = excluded.valid_after
    )
    select exists (select 1 from changed) as changed`
}
