import { sql, type SQL } from 'drizzle-orm'
import type { Role } from '@/auth/roles'

/**
 * The one statement that changes a person's role, holding the rules itself so two requests at once cannot
 * get past them (the Neon HTTP driver has no interactive transactions, so a read before the write proves
 * nothing). It never touches the actor's own row, it writes only while the actor is still an admin (so a
 * demoted admin's change already in flight does not land), and a demotion happens only while another admin exists.
 * The admins are locked (`for update`) in the same statement: two demotions at once queue on those rows, and
 * the second sees the first's change, so the last admin cannot be demoted twice over.
 * One row: `found` (the person exists), `changed` (the role was written).
 */
export function roleUpdate(args: { actorId: string; targetId: string; role: Role }): SQL {
  return sql`
    with admins as (
      select id from users where role = 'admin' for update
    ), changed as (
      update users set role = ${args.role}
      where id = ${args.targetId} and id <> ${args.actorId}
        and exists (select 1 from admins where admins.id = ${args.actorId})
        and (${args.role}::text = 'admin' or exists (select 1 from admins where admins.id <> ${args.targetId}))
      returning id
    )
    select exists (select 1 from users where id = ${args.targetId}) as found, exists (select 1 from changed) as changed`
}
