'use server'

import { eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { projectLinks, projects } from '@/db/schema'
import { failureOf } from '@/lib/action'
import { BELONGS_TO_ORDER, NOT_ALLOWED, orderProjectAccess } from '@/orders/projectAccess'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { safeHttpUrl } from '@/lib/url'

const id = z.string().min(1).max(255)
const name = z.string().trim().min(1, 'Write a name.').max(200, 'Keep the name under 200 characters.')
const label = z.string().trim().min(1, 'Write a label.').max(200, 'Keep the label under 200 characters.')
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

const createSchema = z.object({ name })
const renameSchema = z.object({ id, name })
const notesSchema = z.object({ id, notes: z.string().max(20_000, 'Keep the notes under 20,000 characters.') })
const doneSchema = z.object({ id, done: z.boolean() })
const byId = z.object({ id })
const addLinkSchema = z.object({ projectId: id, label, url })
const updateLinkSchema = z.object({ id, label, url })

const GONE = 'That project is gone.'
const LINK_GONE = 'That link is gone.'

// An order's project is the order's (src/orders/projectAccess.ts): renaming, closing or deleting it from here is
// refused for everyone, and its notes and links are written only by a role that can see orders.

function database() {
  if (!db) throw new Error('No database: the project cannot be saved.')
  return db
}

/** The project a link belongs to; null when the link is gone. */
async function projectOfLink(linkId: string): Promise<string | null> {
  const [link] = await database().select({ projectId: projectLinks.projectId }).from(projectLinks).where(eq(projectLinks.id, linkId)).limit(1)
  return link?.projectId ?? null
}

/** A new, open project with a name and nothing else. */
export async function createProject(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    await requireSectionForAction('projects')
    const data = createSchema.parse(input)
    const newId = crypto.randomUUID()
    await database().insert(projects).values({ id: newId, name: data.name })
    revalidateOffice()
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

export async function renameProject(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('projects')
    const data = renameSchema.parse(input)
    if ((await orderProjectAccess(data.id, user.role)).orderId !== null) return fail(BELONGS_TO_ORDER)
    const [saved] = await database()
      .update(projects)
      .set({ name: data.name, updatedAt: sql`now()` })
      .where(eq(projects.id, data.id))
      .returning({ id: projects.id })
    if (!saved) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** The project's one notes field, saved whole. */
export async function saveProjectNotes(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('projects')
    const data = notesSchema.parse(input)
    if (!(await orderProjectAccess(data.id, user.role)).mayWrite) return fail(NOT_ALLOWED)
    const [saved] = await database()
      .update(projects)
      .set({ notes: data.notes, updatedAt: sql`now()` })
      .where(eq(projects.id, data.id))
      .returning({ id: projects.id })
    if (!saved) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Marks a project done, or open again. Its tasks are left as they are. */
export async function setProjectDone(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('projects')
    const data = doneSchema.parse(input)
    if ((await orderProjectAccess(data.id, user.role)).orderId !== null) return fail(BELONGS_TO_ORDER)
    const [saved] = await database()
      .update(projects)
      .set({ doneAt: data.done ? sql`now()` : null, updatedAt: sql`now()` })
      .where(eq(projects.id, data.id))
      .returning({ id: projects.id })
    if (!saved) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Deletes a project for good. The foreign keys do the rest in the same statement: its tasks and links go
 * with it, and its calendar events stay, with no project.
 */
export async function deleteProject(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('projects')
    const data = byId.parse(input)
    if ((await orderProjectAccess(data.id, user.role)).orderId !== null) return fail(BELONGS_TO_ORDER)
    const [deleted] = await database().delete(projects).where(eq(projects.id, data.id)).returning({ id: projects.id })
    if (!deleted) return fail(GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** A label and an address, added after the project's other links. */
export async function addProjectLink(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const user = await requireSectionForAction('projects')
    const data = addLinkSchema.parse(input)
    const store = database()
    const [project] = await store.select({ id: projects.id }).from(projects).where(eq(projects.id, data.projectId)).limit(1)
    if (!project) return fail(GONE)
    if (!(await orderProjectAccess(data.projectId, user.role)).mayWrite) return fail(NOT_ALLOWED)
    const newId = crypto.randomUUID()
    await store.insert(projectLinks).values({
      id: newId,
      projectId: data.projectId,
      label: data.label,
      url: data.url,
      position: sql`(select coalesce(max(${projectLinks.position}), -1) + 1 from ${projectLinks} where ${projectLinks.projectId} = ${data.projectId})`,
    })
    revalidateOffice()
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

export async function updateProjectLink(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('projects')
    const data = updateLinkSchema.parse(input)
    const projectId = await projectOfLink(data.id)
    if (projectId === null) return fail(LINK_GONE)
    if (!(await orderProjectAccess(projectId, user.role)).mayWrite) return fail(NOT_ALLOWED)
    const [saved] = await database()
      .update(projectLinks)
      .set({ label: data.label, url: data.url, updatedAt: sql`now()` })
      .where(eq(projectLinks.id, data.id))
      .returning({ projectId: projectLinks.projectId })
    if (!saved) return fail(LINK_GONE)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/** Removes a link. One already gone is fine. */
export async function removeProjectLink(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('projects')
    const data = byId.parse(input)
    const projectId = await projectOfLink(data.id)
    if (projectId === null) return ok()
    if (!(await orderProjectAccess(projectId, user.role)).mayWrite) return fail(NOT_ALLOWED)
    const [removed] = await database().delete(projectLinks).where(eq(projectLinks.id, data.id)).returning({ projectId: projectLinks.projectId })
    if (removed) revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
