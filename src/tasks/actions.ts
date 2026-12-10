'use server'

import { and, eq, sql } from 'drizzle-orm'
import { z } from 'zod'
import { requireSectionForAction } from '@/auth/access'
import { db } from '@/db'
import { orderItems, projects, tasks, users } from '@/db/schema'
import { isDay } from '@/kit/days'
import { failureOf } from '@/lib/action'
import { NOT_ALLOWED, mayWriteInProject } from '@/orders/projectAccess'
import { fail, ok, type ActionResult } from '@/lib/result'
import { revalidateOffice } from '@/lib/revalidate'
import { TASK_NOTES_MAX, TASK_TITLE_MAX } from './limits'
import { REPEATS, anchorAfterSave, anchorDayOf, nextDueDay } from './repeat'

const id = z.string().min(1).max(255)
const title = z.string().trim().min(1, 'Write a title.').max(TASK_TITLE_MAX, `Keep the title under ${TASK_TITLE_MAX} characters.`)
const referenceId = z.string().min(1).max(255).nullable()
const dueDay = z.string().refine(isDay, 'Pick a real day.').nullable()

const addSchema = z.object({
  title,
  ownerId: referenceId.optional(),
  dueDay: dueDay.optional(),
  projectId: referenceId.optional(),
})

const updateSchema = z
  .object({
    id,
    title,
    ownerId: referenceId,
    dueDay,
    notes: z.string().max(TASK_NOTES_MAX, `Keep the notes under ${TASK_NOTES_MAX.toLocaleString('en-US')} characters.`),
    projectId: referenceId,
    repeat: z.enum(REPEATS).nullable(),
  })
  .superRefine((task, ctx) => {
    if (task.repeat !== null && task.dueDay === null) ctx.addIssue({ code: 'custom', path: ['dueDay'], message: 'A repeat needs a due day.' })
  })

const byId = z.object({ id })

/** What the task side says when asked to delete the task an order line points at. */
const BUILD_TASK = "This is an order's build task. Mark the item From stock on the order."

function database() {
  if (!db) throw new Error('No database: the task cannot be saved.')
  return db
}

/** An owner must be a real user and a project a real project: the field to mark when one is not, or null. */
async function unknownReference(ownerId: string | null | undefined, projectId: string | null | undefined) {
  const store = database()
  if (ownerId) {
    const [owner] = await store.select({ id: users.id }).from(users).where(eq(users.id, ownerId)).limit(1)
    if (!owner) return fail('Check the marked fields.', { ownerId: 'Pick someone from the list.' })
  }
  if (projectId) {
    const [project] = await store.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).limit(1)
    if (!project) return fail('Check the marked fields.', { projectId: 'Pick a project from the list.' })
  }
  return null
}

/** One line and Enter: a title, and the owner, day and project the place it was typed in gives it. */
export async function addTask(input: unknown): Promise<ActionResult<{ id: string }>> {
  try {
    const user = await requireSectionForAction('home')
    const data = addSchema.parse(input)
    const refused = await unknownReference(data.ownerId, data.projectId)
    if (refused) return refused
    // An order's project takes tasks only from a role that can see orders
    if (!(await mayWriteInProject(data.projectId, user.role))) return fail(NOT_ALLOWED)
    const newId = crypto.randomUUID()
    await database()
      .insert(tasks)
      .values({ id: newId, title: data.title, ownerId: data.ownerId ?? null, dueDay: data.dueDay ?? null, projectId: data.projectId ?? null })
    revalidateOffice()
    return ok({ id: newId })
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Everything a task has. A repeat needs a due day, and aims each next one at that day of the month. An order's
 * build task (an order line points at it) keeps its project and stays without a repeat, whatever is sent: the
 * order owns those. A task never becomes a build task after it is made, so reading that first holds.
 */
export async function updateTask(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('home')
    const data = updateSchema.parse(input)
    const store = database()
    const [before] = await store
      .select({ projectId: tasks.projectId, dueDay: tasks.dueDay, repeat: tasks.repeat, repeatAnchorDay: tasks.repeatAnchorDay, buildItemId: orderItems.id })
      .from(tasks)
      .leftJoin(orderItems, eq(orderItems.taskId, tasks.id))
      .where(eq(tasks.id, data.id))
      .limit(1)
    const build = before !== undefined && before.buildItemId != null
    const next = build ? { ...data, projectId: before.projectId, repeat: before.repeat } : data
    const refused = await unknownReference(next.ownerId, build ? null : next.projectId)
    if (refused) return refused
    // A task in an order's project, or one moved into it, is changed only by a role that can see orders (a
    // creator may tick it off, nothing more)
    if (!(await mayWriteInProject(before?.projectId, user.role))) return fail(NOT_ALLOWED)
    if (next.projectId !== before?.projectId && !(await mayWriteInProject(next.projectId, user.role))) return fail(NOT_ALLOWED)
    const [saved] = await store
      .update(tasks)
      .set({
        title: next.title,
        ownerId: next.ownerId,
        dueDay: next.dueDay,
        notes: next.notes,
        projectId: next.projectId,
        repeat: next.repeat,
        repeatAnchorDay: anchorAfterSave(before, next),
        updatedAt: sql`now()`,
      })
      .where(eq(tasks.id, data.id))
      .returning({ id: tasks.id })
    if (!saved) return fail('That task is gone.')
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Checks a task off. Already done, it does nothing. A repeating task with a due day makes the next one in
 * the same statement (the Neon HTTP driver has no interactive transactions, and one statement is atomic):
 * the update takes the row only while it is still open and still as it was read, and the insert copies from
 * the row the update returned, so two racing completions make one successor, and a completion never lands
 * without it. A completion that finds the row changed under it reads it again. No copy is made while an
 * open one this task made already exists (it was kept, edited, when the task was reopened), so completing
 * it again never leaves two.
 */
export async function completeTask(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('home')
    const { id: taskId } = byId.parse(input)
    const store = database()
    for (let attempt = 0; attempt < 3; attempt++) {
      const [task] = await store
        .select({ dueDay: tasks.dueDay, repeat: tasks.repeat, repeatAnchorDay: tasks.repeatAnchorDay, completedAt: tasks.completedAt, projectId: tasks.projectId })
        .from(tasks)
        .where(eq(tasks.id, taskId))
        .limit(1)
      if (!task) return fail('That task is gone.')
      // Done already (by someone else, a moment ago, perhaps): the pages are refreshed so they show it
      if (task.completedAt) {
        revalidateOffice()
        return ok()
      }
      const repeats = task.repeat !== null && task.dueDay !== null
      const anchor = task.repeatAnchorDay ?? (task.dueDay ? anchorDayOf(task.dueDay) : null)
      const next = repeats ? nextDueDay(task.dueDay!, task.repeat!, anchor!) : null
      const result = await store.execute<{ project_id: string | null; next_id: string | null }>(sql`
        with done as (
          update tasks set completed_at = now(), updated_at = now()
          where id = ${taskId} and completed_at is null
            and due_day is not distinct from ${task.dueDay}::date
            and repeat is not distinct from ${task.repeat}::varchar
            and repeat_anchor_day is not distinct from ${task.repeatAnchorDay}::smallint
          returning id, title, owner_id, notes, project_id, repeat
        ), next as (
          insert into tasks (id, title, owner_id, due_day, notes, project_id, repeat, repeat_anchor_day, repeat_of_id)
          select ${crypto.randomUUID()}, title, owner_id, ${next}::date, notes, project_id, repeat, ${anchor}::smallint, id
          from done where ${next}::date is not null
            and not exists (select 1 from tasks open_copy where open_copy.repeat_of_id = done.id and open_copy.completed_at is null)
          returning id
        )
        select done.project_id, (select id from next) as next_id from done
      `)
      const [completed] = result.rows
      if (completed) {
        revalidateOffice()
        return ok()
      }
    }
    return fail('That did not save. Try again.')
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Un-checks a task. The successor its completion made is deleted in the same statement, if it is still open
 * and nobody has edited it (`updated_at = created_at`); otherwise it stays.
 */
export async function reopenTask(input: unknown): Promise<ActionResult> {
  try {
    await requireSectionForAction('home')
    const { id: taskId } = byId.parse(input)
    await database().execute(sql`
      with reopened as (
        update tasks set completed_at = null, updated_at = now()
        where id = ${taskId} and completed_at is not null
        returning id, project_id
      ), dropped as (
        delete from tasks where repeat_of_id in (select id from reopened) and completed_at is null and updated_at = created_at
        returning id
      )
      select project_id from reopened
    `)
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}

/**
 * Deletes a task for good. One in an order's project only by a role that can see orders; and never an order's
 * build task (the task a line points at), open or finished: that goes from the order, by marking the item From
 * stock. The delete carries that check itself.
 */
export async function deleteTask(input: unknown): Promise<ActionResult> {
  try {
    const user = await requireSectionForAction('home')
    const { id: taskId } = byId.parse(input)
    const store = database()
    const [task] = await store
      .select({ projectId: tasks.projectId, buildItemId: orderItems.id })
      .from(tasks)
      .leftJoin(orderItems, eq(orderItems.taskId, tasks.id))
      .where(eq(tasks.id, taskId))
      .limit(1)
    if (!(await mayWriteInProject(task?.projectId, user.role))) return fail(NOT_ALLOWED)
    if (task !== undefined && task.buildItemId != null) return fail(BUILD_TASK)
    await store.delete(tasks).where(and(eq(tasks.id, taskId), sql`not exists (select 1 from order_items line where line.task_id = tasks.id)`))
    revalidateOffice()
    return ok()
  } catch (error) {
    return failureOf(error)
  }
}
