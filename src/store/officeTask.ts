import 'server-only'
import { sql } from 'drizzle-orm'
import { todayInStudio } from '@/kit/days'
import { database } from '@/orders/write'
import { titleLock } from '@/payments/statements'
import { getBuildOwnerId } from '@/settings/queries'

/**
 * A task for the office, in no project, once while one with this title is open (the title locked first, so two calls
 * at once raise one). The title never holds a customer field or a whole token: the caller names a link by its last six characters.
 */
export async function officeTask(title: string): Promise<void> {
  const store = database()
  const owner = await getBuildOwnerId()
  await store.batch([
    store.execute(titleLock(title)),
    store.execute(sql`
      insert into tasks (id, title, owner_id, due_day, project_id)
      select gen_random_uuid()::text, ${title}, ${owner}::varchar, ${todayInStudio()}::date, null::varchar
      where not exists (select 1 from tasks t where t.title = ${title} and t.completed_at is null)`),
  ])
}
