import 'server-only'
import { asc } from 'drizzle-orm'
import { db } from '@/db'
import { quickLinks } from '@/db/schema'

export type QuickLink = { id: string; name: string; url: string; faviconUrl: string | null }

/** Every quick link, in the studio's order (shared by everyone). Throws with no database. */
export async function listQuickLinks(): Promise<QuickLink[]> {
  if (!db) throw new Error('No database: the quick links cannot be read.')
  return db
    .select({ id: quickLinks.id, name: quickLinks.name, url: quickLinks.url, faviconUrl: quickLinks.faviconUrl })
    .from(quickLinks)
    .orderBy(asc(quickLinks.orderIndex), asc(quickLinks.createdAt), asc(quickLinks.id))
}
