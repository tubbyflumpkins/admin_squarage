import { sql, type SQL } from 'drizzle-orm'

/**
 * The one statement that sets a person's password hash and marks them in `session_cutoffs` (`valid_after` is
 * the database's `now()`, inserted or moved forward). One statement, so the hash and the row are written
 * together or not at all (the Neon HTTP driver has no interactive transactions).
 *
 * What ends the old sessions is the new hash itself: a session carries the proof of the hash it signed in against
 * (`passwordProof`), and every request compares it with the proof of the hash stored now. Whichever hash a
 * sign-in racing this change read, its next request is compared with the hash stored then, so there is no window.
 * The cutoff row only says "this password has been changed since proofs began": from then on a token with no
 * proof (an older one, or the old admin's) is refused. Nothing compares a time with `valid_after`.
 *
 * With `heldTo`, it writes only while the stored hash is still that one, so a change meanwhile is not written
 * over. One row: `changed` (the password and the cutoff row were written).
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
