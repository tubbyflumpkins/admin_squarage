'use server'

import { asc, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { quickLinks } from '@/db/schema'
import { failureOf } from '@/lib/action'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { safeHttpUrl } from '@/lib/url'
import { siteIconFor } from './siteIcon'

// The quick_links table is the old admin's, still live on it: rows are written the way it writes them
// (order_index 0, 1, 2... in the list's order; timestamps without a zone, set from here), so it keeps reading them.

const id = z.string().min(1).max(255)
const name = z.string().trim().min(1, 'Write a name.').max(200, 'Keep the name under 200 characters.')
/** A typed address, kept only as an http or https link (`safeHttpUrl`). */
const url = z
  .string()
  .max(2000, 'Keep the address under 2,000 characters.')
  .transform((text, ctx) => {
    const safe = safeHttpUrl(text)
    if (safe === null) {
      ctx.addIssue({ code: 'custom', message: 'Use a web address that starts with http or https.' })
      return z.NEVER
    }
    return safe
  })

const addSchema = z.object({ name, url })
const updateSchema = z.object({ id, name, url })
const byId = z.object({ id })
const moveSchema = z.object({ id, direction: z.enum(['up', 'down']) })

const GONE = 'That link is gone.'

function database() {
  if (!db) throw new Error('No database: the link cannot be saved.')
  return db
}

/** The site an address is on, to tell whether a stored icon still fits it. */
function siteOf(address: string): string | null {
  try {
    return new URL(address).hostname
  } catch {
    return null
  }
}

/** A new link, last in the list, with its site's icon address (`siteIconFor`), as the old admin stored one. */
export async function addLink(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('home')
    const data = addSchema.parse(input)
    const now = new Date()
    await database()
      .insert(quickLinks)
      .values({
        id: crypto.randomUUID(),
        name: data.name,
        url: data.url,
        faviconUrl: siteIconFor(data.url),
        orderIndex: sql`(select coalesce(max(order_index), -1) + 1 from quick_links)`,
        createdAt: now,
        updatedAt: now,
      })
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * A link's name and address. A stored icon stays while the address keeps its site; on another site the new
 * site's icon address takes its place.
 */
export async function updateLink(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('home')
    const data = updateSchema.parse(input)
    const store = database()
    const [current] = await store.select({ url: quickLinks.url }).from(quickLinks).where(eq(quickLinks.id, data.id)).limit(1)
    if (!current) return fail(GONE)
    // The stored address is read as a typed one is (an old row may have no scheme), so its site is still known
    const sameSite = siteOf(safeHttpUrl(current.url) ?? current.url) === siteOf(data.url)
    const [saved] = await store
      .update(quickLinks)
      .set({ name: data.name, url: data.url, ...(sameSite ? {} : { faviconUrl: siteIconFor(data.url) }), updatedAt: new Date() })
      .where(eq(quickLinks.id, data.id))
      .returning({ id: quickLinks.id })
    if (!saved) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Takes a link out and closes the gap in one statement: the links after it move up one, as the old admin
 * numbers them. One already gone is ok: the person wanted it gone, and it is.
 */
export async function removeLink(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('home')
    const { id: linkId } = byId.parse(input)
    await database().execute(sql`
      with gone as (delete from quick_links where id = ${linkId} returning id)
      update quick_links q set order_index = kept.position
      from (
        select id, (row_number() over (order by order_index, created_at, id) - 1)::int as position
        from quick_links where id <> ${linkId}
      ) kept
      where q.id = kept.id and q.order_index <> kept.position and exists (select 1 from gone)
    `)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * One place up or down: the link trades places with its neighbour, in one statement that writes only the rows
 * whose number changes. Only the moved link counts as edited. At either end it does nothing.
 */
export async function moveLink(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('home')
    const data = moveSchema.parse(input)
    const store = database()
    const order = await store
      .select({ id: quickLinks.id, orderIndex: quickLinks.orderIndex })
      .from(quickLinks)
      .orderBy(asc(quickLinks.orderIndex), asc(quickLinks.createdAt), asc(quickLinks.id))
    const at = order.findIndex((link) => link.id === data.id)
    if (at === -1) return fail(GONE)
    const to = data.direction === 'up' ? at - 1 : at + 1
    if (to < 0 || to >= order.length) return ok()

    const moved = [...order]
    ;[moved[at], moved[to]] = [moved[to], moved[at]]
    // Each link's place is its position; only those that differ from what is stored are written
    const changes = moved.map((link, position) => ({ id: link.id, position })).filter(({ id: linkId, position }) => order.find((l) => l.id === linkId)!.orderIndex !== position)
    if (changes.length > 0) {
      const values = sql.join(
        changes.map(({ id: linkId, position }) => sql`(${linkId}, ${position}::int)`),
        sql`, `,
      )
      await store.execute(sql`
        update quick_links q set order_index = v.position,
          updated_at = case when q.id = ${data.id} then now()::timestamp else q.updated_at end
        from (values ${values}) as v(id, position)
        where q.id = v.id
      `)
    }
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
